/// <reference types="../../script/types.d.ts" />
import logger from '@wdio/logger'
import {
  attachTraceArtifact,
  beginDriverCommand,
  captureAndAttachScreenshot,
  clearReadValues,
  configureInputMasking,
  configureOrderRecording,
  marksCommand,
  recordsOrder,
  configureSecretRedaction,
  errorMessage,
  FINAL_SNAPSHOT_COMMAND,
  finalizeTraceExport,
  lastRenderedScreenshot,
  mapCommandToAction,
  attemptTraceContext,
  orderedReplay,
  originPatterns,
  propagateTraceContext,
  propagateTraceContextViaCdp,
  type PropagationStop,
  type PropagationStopOptions,
  startNetworkReplay,
  stopNetworkReplay,
  stepMetadataUid,
  TestAttemptTracker,
  upsertRichestSnapshot,
  withTimeout,
  type TraceArtifact,
  type TraceExportContext,
  restoreBrowserFocus
} from '@wdio/devtools-core'
import { openPageCdpSession, type CdpSessionLike } from './cdp-session.js'
import { TypedInputReads } from './typed-input.js'
import { getAllureSink } from './allure.js'
import {
  wireSpecExpect,
  wireAssertCapture,
  type ExpectAssertion
} from './assert-capture.js'
import { AssertionTracker } from './assertion-tracker.js'
import {
  cucumberScenarioUid,
  hookTestUid,
  isFailedResult,
  recordRetriedAttempt,
  stampTestState,
  type HookTest,
  type TestOutcomeResult
} from './test-metadata.js'
import { resolveCallSourceFromFrame, specFrameBelow } from './call-source.js'
import { TraceSliceTracker } from './trace-slices.js'
import {
  captureActionSnapshot,
  isServiceProbe,
  settleAfterLastAction,
  takeGuardedScreenshot
} from './action-snapshot.js'
import {
  assertDevToolsMode,
  capturesTrace,
  ignoredOptionsWarning,
  isWaitCommand,
  replaysPageLoads,
  sessionHasDocument,
  skipsCapture,
  startsBackend,
  type ActionSnapshot,
  type TestMetadataMap,
  observesPage,
  formatTraceparent
} from '@wdio/devtools-shared'
import { SevereServiceError } from 'webdriverio'
import type { Services, Capabilities, Options, Reporters } from '@wdio/types'
import type { WebDriverCommands } from '@wdio/protocols'

import { SessionCapturer } from './session.js'
import { TestReporter } from './reporter.js'
import { DevToolsAppLauncher } from './launcher.js'
import { resolveServiceOutputDir } from './output-dir.js'
import {
  chrome150InputRegressionWarning,
  getBrowserObject,
  isUserSpecFile
} from './utils.js'
import { ScreencastLifecycle } from './screencast-lifecycle.js'
import {
  attachBidiListeners,
  restartBidiCapture,
  subscribeResponseStarted
} from './bidi-listeners.js'
import {
  wdioInterceptTransport,
  wdioPropagationTransport
} from './network-replay.js'
import { type ServiceOptions, TraceType } from './types.js'
import type { GetSnapshotOptions, GetSnapshotResult } from '@wdio/elements'
import {
  CONTEXT_CHANGE_COMMANDS,
  HOOKS_SETTLE_TIMEOUT_MS,
  INTERNAL_COMMANDS,
  LOCATOR_COMMANDS,
  PAGE_TRANSITION_COMMANDS,
  PROPAGATION_TIMEOUT_MS
} from './constants.js'
import { inPageProbesDeadlock, isAppiumSession } from './mobile.js'
import { resolveSessionMetadata } from './session-metadata.js'
import { stampRunnerMetadata } from './wdio-runner-id.js'
import { publishConfigFile } from './standalone.js'
import { InterceptedNetwork } from './intercepted-network.js'
import { dashboardAddress } from './dashboard-address.js'
import {
  reportKeptSessionClean,
  resetReusedSession,
  resetsReusedSession
} from './reused-session.js'
import {
  CommandStack,
  HooksInFlight,
  isServiceWork,
  runAsServiceWork,
  waitConditionId,
  withinWaitCondition,
  type CommandFrame
} from './command-stack.js'
import { readOrderMark } from './order-mark.js'
import { OrderedReplayHooks, prepareReplaySession } from './ordered-replay.js'

export * from './types.js'
export const launcher = DevToolsAppLauncher

const log = logger('@wdio/devtools-service')

function detachQuietly(session: CdpSessionLike) {
  return withTimeout(
    Promise.resolve()
      .then(() => session.detach?.())
      .catch(() => undefined),
    PROPAGATION_TIMEOUT_MS,
    undefined,
    () => log.debug('otel.propagateTo: a CDP session did not detach in time')
  )
}

/** Core returns a screenshot with no elements when the page source times out; replaying that frame would show an empty page. */
function isCompleteFrame(
  snap: ActionSnapshot | null | undefined
): snap is ActionSnapshot & { screenshot: string } {
  return Boolean(snap?.screenshot && snap.elements?.length)
}
const INITIAL_CAPTURE_MAX_ATTEMPTS = 2

export { setupForDevtools } from './standalone.js'

export default class DevToolsHookService implements Services.ServiceInstance {
  #testReporters: TestReporter[] = []
  #sessionCapturer: SessionCapturer
  #browser?: WebdriverIO.Browser
  #options: ServiceOptions
  #resetsReusedSession = false
  #actionSnapshots: ActionSnapshot[] = []
  /** The slot `#finalizePerScenario` last captured, so `after()`'s second pass
   *  does not pay for it again. Tracked rather than scanned from
   *  #actionSnapshots: the last action's pre-capture holds the same command
   *  and timestamp whenever the previous action ended in the same
   *  millisecond, so a scan mistook it for this slot and skipped the only
   *  capture of the last action's result. */
  #finalizedSlot?: { command: string; timestamp: number }
  #nativeNetwork?: InterceptedNetwork
  #assertionTracker: AssertionTracker
  #screencast: ScreencastLifecycle
  #slices: TraceSliceTracker

  constructor(
    serviceOptions: ServiceOptions = {},
    _capabilities?: unknown,
    config?: unknown
  ) {
    assertDevToolsMode(serviceOptions.mode)
    this.#options = serviceOptions
    this.#resetsReusedSession = resetsReusedSession(config)
    this.#applyOptions(serviceOptions)
    try {
      originPatterns(this.#propagateTo() ?? [])
    } catch (err) {
      throw new SevereServiceError(errorMessage(err))
    }
    this.#sessionCapturer = new SessionCapturer({
      captureOutput: observesPage(serviceOptions.mode)
    })
    this.#assertionTracker = new AssertionTracker({
      getCapturer: () => this.#sessionCapturer,
      getBrowser: () => this.#browser,
      getTestUid: () => this.#currentTestUid,
      getStepUid: () => this.#currentStepUid,
      waitConditionId,
      sessionReplaced: () =>
        this.#lastActionSessionId !== undefined &&
        this.#browser?.sessionId !== this.#lastActionSessionId,
      options: this.#options,
      actionSnapshots: this.#actionSnapshots
    })
    this.#screencast = new ScreencastLifecycle({
      options: this.#options,
      getBrowser: () => this.#browser,
      getCapturer: () => this.#sessionCapturer,
      getOutputDir: () => this.#outputDir,
      getTestUid: () => this.#currentTestUid,
      getTestStartWallTime: () => this.#currentTestStartWallTime,
      onArtifact: (artifact) => this.#artifacts.push(artifact),
      log: (level, message) => log[level](message)
    })
    this.#slices = new TraceSliceTracker({
      options: this.#options,
      getBrowser: () => this.#browser,
      getCapturer: () => this.#sessionCapturer,
      getAttemptBase: () => this.#attemptTracker.base,
      buildExportContext: (browser) => this.#traceContext(browser)
    })
  }

  /** Applies the masking and redaction options, and warns about any the run's mode ignores. */
  #applyOptions(options: ServiceOptions) {
    configureInputMasking(options)
    configureOrderRecording(options.recordOrder)
    for (const warning of configureSecretRedaction(
      options,
      process.env,
      (message) => log.warn(message)
    )) {
      log.warn(warning)
    }
    const policyWarning = ignoredOptionsWarning(options, options.mode)
    if (policyWarning) {
      log.warn(policyWarning)
    }
    this.#warnManifestOverride(options)
  }

  #orderedReplay = new OrderedReplayHooks()
  /** Which commands are rows: top-level user commands, and the commands an open wait issued. */
  #commandStack = new CommandStack()
  #hooksInFlight = new HooksInFlight()

  /** Closes the running command's screenshot-polling suppression window. Single
   *  slot because WDIO serialises commands per session; a concurrent pair (e.g.
   *  multiremote) closes the earlier window early, degrading to unguarded
   *  polling rather than stalling the recorder. */
  #closeCommandWindow?: () => void
  #typedInput = new TypedInputReads()

  /** Current test UID, set in beforeTest(), used by afterCommand() to tag commands. */
  #currentTestUid?: string
  /** The test whose attempt the browser's requests carry: set at each test's start, cleared at its end. */
  #attemptUid?: string
  #propagationStop?: PropagationStop
  #propagationArm?: Promise<void>
  #propagationGeneration = 0
  #reloadGeneration = -1
  /** Current Cucumber step UID, set in beforeStep(), used by afterCommand() to
   *  nest commands under the step in the trace group tree (C2). */
  #currentStepUid?: string
  /** Per-scenario step counter for stable, collision-free step uids. */
  #currentStepIndex = 0
  /** True when a reporter whose name contains "allure" is in the WDIO config (detected in
   *  beforeSession) — auto-enables the artifacts manifest even if the option
   *  isn't set, since session/spec-scoped Allure attach reads it. */
  #allureReporterConfigured = false

  /** Wall-clock ms at the current test's start, set in beforeTest/beforeScenario;
   *  the lower bound of that test's video frame window (per-test slicing). */
  #currentTestStartWallTime = 0
  /** The sessions the last action and the last page-changing action ran on, for the final capture to check against whichever of the two it captures: a session that replaced it since (a hook's `reloadSession`) holds no page of that action. */
  #lastActionSessionId?: string
  #lastChangeSessionId?: string
  #awaitingInitialCapture = true
  #initialCaptureAttempts = 0
  #lastFinalSnapshot?: ActionSnapshot
  #userCommandsSinceFinal = 0
  #endFrameCheckDisabled = false

  /** Map of testUid → metadata for trace group events and per-spec partitioning. */
  #testMetadata: TestMetadataMap = new Map()

  /** Per-test attempt ledger. A specFileRetries rerun is a fresh worker, so its
   *  numbering starts at the attempt its runner reports (see TestReporter). */
  #attemptTracker = new TestAttemptTracker()

  /** Every trace/video artifact seen this run (retained or not), for the
   *  end-of-run artifacts manifest. Populated via the context's onArtifact. */
  #artifacts: TraceArtifact[] = []

  /** Assemble the framework-agnostic trace-export context from this service's
   *  state. Output dir ignores the spec range — WDIO writes next to config. */
  #traceContext(browser: WebdriverIO.Browser): TraceExportContext {
    return {
      mode: this.#options.mode,
      policy: this.#options.tracePolicy,
      granularity: this.#options.traceGranularity,
      format: this.#options.traceFormat,
      capturer: this.#sessionCapturer,
      actionSnapshots: this.#actionSnapshots,
      screencastFrames: this.#screencast.filmstripFramesForExport(),
      accumulatedFrames: this.#screencast.accumulatedFrames,
      sessionId: browser.sessionId,
      capabilities: browser.capabilities,
      testMetadata: this.#testMetadata,
      attemptInfoAvailable: true,
      outcomes: this.#attemptTracker,
      ranges: this.#slices.ranges,
      flushed: this.#slices.flushed,
      resolveOutputDir: () => this.#outputDir,
      log: (level, msg) => log[level](msg),
      emitManifest:
        this.#options.otel !== undefined ||
        (this.#options.emitArtifactsManifest ?? this.#allureReporterConfigured),
      collectedArtifacts: this.#artifacts,
      onArtifact: (a) => this.#artifacts.push(a),
      // Settled under core's timeout cap before anything is written — every
      // slice as well as the final export, since a slice written before the
      // viewport read lands carries the fallback and cannot be corrected after
      // the fact. A `getWindowSize` left hanging by a tearing-down session
      // degrades to that fallback instead of deadlocking the export.
      metadataCapture: this.#metadataCapture
    }
  }

  /**
   * allows to define the type of data being captured to hint the
   * devtools app which data to expect
   */
  captureType = TraceType.Testrunner

  // This is used to track if the injection script is currently being injected
  #injecting = false

  /** In-flight session-metadata resolution. It runs on the driver, so it lands
   *  after `before()` returns; finalize has to wait for it or a spec that fails
   *  immediately exports the fallback viewport and no device. Never rejects, so
   *  holding it unhandled until finalize attaches cannot crash the run. */
  #metadataCapture?: Promise<void>

  async before(
    caps: Capabilities.W3CCapabilities,
    __: string[],
    browser: WebdriverIO.Browser
  ) {
    if (this.#resetsReusedSession) {
      await runAsServiceWork(() => resetReusedSession(browser))
    }
    this.#browser = browser

    const versionWarning = chrome150InputRegressionWarning(browser.capabilities)
    if (versionWarning) {
      log.warn(versionWarning)
    }

    /**
     * create a new session capturer instance with the devtools options
     */
    const wdioCaps = caps as Capabilities.W3CCapabilities & {
      'wdio:devtoolsOptions'?: ServiceOptions
    }
    this.#sessionCapturer = new SessionCapturer({
      ...dashboardAddress(wdioCaps['wdio:devtoolsOptions']),
      captureOutput: observesPage(this.#options.mode)
    })
    this.#forgetFinalFrame()
    this.#sessionCapturer.traceMode = this.#options.mode ?? 'live'
    this.#sessionCapturer.pageResourceStore.configure(this.#options)
    // The dashboard window took the front; Safari clicks reach nothing there.
    if (startsBackend(this.#options.mode)) {
      const caps = browser.capabilities as
        { browserName?: string; platformName?: string } | undefined
      restoreBrowserFocus({
        browserName: caps?.browserName,
        platformName: caps?.platformName,
        host: (browser.options as { hostname?: string } | undefined)?.hostname,
        onError: (message) => log.warn(message)
      })
    }
    stampRunnerMetadata(this.#sessionCapturer, browser, this.captureType)
    publishConfigFile(this.#sessionCapturer)

    if (
      this.#options.captureAssertions !== false &&
      observesPage(this.#options.mode)
    ) {
      wireAssertCapture(
        () => this.#sessionCapturer,
        () => this.#currentTestUid
      )
    }
    this.#captureSpecExpect()

    /**
     * Block until injection completes BEFORE any test commands.
     * Skip on native mobile — Appium sessions don't support WebDriver BiDi
     * and the injection always fails with SevereServiceError.
     */
    if (!isAppiumSession(browser) && observesPage(this.#options.mode)) {
      try {
        await this.#injectScriptSync(browser)
      } catch (err) {
        log.error(
          `Failed to inject script at session start: ${errorMessage(err)}`
        )
      }
    }

    await this.#attachBidi(browser, this.#sessionCapturer)

    await this.#screencast.start(browser)
    if (observesPage(this.#options.mode)) {
      this.#nativeNetwork = new InterceptedNetwork(caps, this.#sessionCapturer)
      await this.#nativeNetwork.start(browser)
    }

    /**
     * Propagate session metadata at the beginning of the session. Not awaited
     * here, so session start is never held up by a driver round trip — but
     * tracked, because finalize must not export before it lands.
     */
    this.#metadataCapture = this.#captureSessionMetadata(browser)

    /**
     * Runtime DOM snapshot for agent auto-healing loops. Calls into
     * @wdio/elements' getSnapshot() directly — no trace-mode overhead,
     * no screenshot round-trip, no page-settling.
     *
     * Returns { format, text, elements, refs? } — see @wdio/elements GetSnapshotResult.
     */
    browser.addCommand(
      'getSnapshot',
      async (options?: GetSnapshotOptions): Promise<GetSnapshotResult> => {
        try {
          const { getSnapshot } = await import('@wdio/elements')
          return await getSnapshot(browser, options)
        } catch (err) {
          log.warn(`getSnapshot failed: ${errorMessage(err)}`)
          return {
            format: 'legacy',
            text: '[Snapshot unavailable]',
            elements: {}
          }
        }
      }
    )

    browser.addCommand(
      'getTraceparent',
      async (): Promise<string | undefined> => {
        // Live mode ignores `otel`, so an id given out here would reach no manifest.
        if (startsBackend(this.#options.mode)) {
          return undefined
        }
        const context = this.#attemptContext()
        return context
          ? formatTraceparent(context, context.traceFlags)
          : undefined
      }
    )
  }

  /** Resolve what the session can state about itself and both store and publish
   *  it. Stored, because the exporter serializes the capturer's own metadata:
   *  `sendUpstream` alone reached a live dashboard and was dropped before the
   *  zip, which is why a native capture claimed a 1280x720 viewport it never
   *  measured. */
  async #captureSessionMetadata(browser: WebdriverIO.Browser): Promise<void> {
    try {
      this.#sessionCapturer.mergeMetadata(
        await resolveSessionMetadata(
          browser,
          this.captureType,
          observesPage(this.#options.mode)
        )
      )
    } catch (err) {
      log.warn(`Could not capture session metadata: ${errorMessage(err)}`)
    }
  }

  // The method signature is corrected to use W3CCapabilities
  beforeSession(
    config: Options.Testrunner,
    capabilities: Capabilities.W3CCapabilities
  ) {
    const isMultiRemote =
      !('browserName' in capabilities) && !('platformName' in capabilities)
    if (isMultiRemote) {
      throw new SevereServiceError(
        'The DevTools hook does not support multiremote yet'
      )
    }

    if ('reporters' in config) {
      // Detect the Allure reporter (before we append our own) so the artifacts
      // manifest auto-enables for session/spec-scoped Allure attach.
      this.#allureReporterConfigured = (config.reporters || []).some((r) => {
        const name = Array.isArray(r) ? r[0] : r
        return typeof name === 'string' && name.includes('allure')
      })
      const self = this
      config.reporters = [
        ...(config.reporters || []),
        /**
         * class wrapper to make sure we can access the reporter instance
         */
        class DevToolsReporter extends TestReporter {
          constructor(options: Reporters.Options) {
            super(
              options,
              (upstreamData) =>
                self.#sessionCapturer.sendUpstream('suites', upstreamData),
              (location: string) => {
                self.#sessionCapturer.ensureSourceLoaded(location)
              },
              (test) =>
                recordRetriedAttempt(self.#attemptTracker, self.#testMetadata, {
                  retried: test,
                  current: self.#currentTestUid
                }),
              (attempt: number) =>
                self.#attemptTracker.startNumberingAt(attempt)
            )
            self.#testReporters.push(this)
          }
        }
      ]
    }
  }

  // The listeners add no protocol traffic (WDIO subscribed already); a replayed rerun also adds its intercept.
  async #attachBidi(browser: WebdriverIO.Browser, capturer: SessionCapturer) {
    if (!browser.isBidi) {
      if (this.#canPropagate(browser)) {
        await this.#armPropagation(browser, capturer)
      } else if (this.#propagateTo()?.length) {
        const browserName = browser.capabilities.browserName ?? 'this browser'
        log.warn(
          `otel.propagateTo cannot add traceparent in this session: ${browserName} without WebDriver BiDi has no way to modify requests. Run on Chrome or Edge, or on Firefox with BiDi (off when wdio:enforceWebDriverClassic is set).`
        )
      }
      return
    }
    if (observesPage(this.#options.mode)) {
      await attachBidiListeners(browser, capturer)
    }
    await this.#armReplay(browser, capturer)
    await this.#armPropagation(browser, capturer)
  }

  // Chromium holds fetch and XHR over CDP without BiDi; no other browser without BiDi can modify a request.
  #canPropagate(browser: WebdriverIO.Browser) {
    return browser.isBidi || !replaysPageLoads(browser.capabilities)
  }

  // Live mode ignores `otel`, so it neither propagates nor warns about BiDi.
  #propagateTo() {
    return startsBackend(this.#options.mode)
      ? undefined
      : this.#options.otel?.propagateTo
  }

  // A replayed rerun holds the same requests, so a second intercept would answer each one twice.
  async #armPropagation(
    browser: WebdriverIO.Browser,
    capturer: SessionCapturer
  ) {
    const arm = this.#replacePropagation(browser, capturer)
    this.#propagationArm = arm
    try {
      await withTimeout(arm, PROPAGATION_TIMEOUT_MS, undefined, () => {
        if (this.#propagationArm !== arm) {
          return
        }
        this.#propagationGeneration++
        this.#propagationArm = undefined
        log.warn(
          `otel.propagateTo: requests in this session will not carry traceparent (setting up the intercept took longer than ${PROPAGATION_TIMEOUT_MS} ms)`
        )
      })
    } catch (err) {
      log.warn(
        `otel.propagateTo: requests in this session will not carry traceparent (${errorMessage(err)})`
      )
    }
  }

  async #replacePropagation(
    browser: WebdriverIO.Browser,
    capturer: SessionCapturer
  ) {
    const generation = this.#propagationGeneration
    await this.#stopPropagation()
    const origins = this.#propagateTo()
    if (!origins?.length) {
      return
    }
    if (capturer.networkReplay) {
      log.warn(
        'otel.propagateTo is skipped in a replayed rerun; its requests already go to the recording'
      )
      return
    }
    const stop = replaysPageLoads(browser.capabilities)
      ? await propagateTraceContext(
          wdioPropagationTransport(browser),
          origins,
          () => this.#attemptContext(),
          (level, message) => log[level](message)
        )
      : await this.#armCdpPropagation(browser, origins)
    if (generation !== this.#propagationGeneration) {
      this.#retirePropagation(
        stop,
        generation < this.#reloadGeneration ? { sessionGone: true } : undefined
      )
      return
    }
    this.#propagationStop = stop
  }

  // BiDi cannot exclude page loads on ChromeDriver, and a held page load deadlocks a classic click, so Chromium holds requests over CDP.
  async #armCdpPropagation(
    browser: WebdriverIO.Browser,
    origins: string[]
  ): Promise<PropagationStop | undefined> {
    const session = await openPageCdpSession(browser, PROPAGATION_TIMEOUT_MS)
    if (!session) {
      log.warn(
        'otel.propagateTo on Chrome and Edge needs a CDP session: puppeteer-core is missing (npm install -D puppeteer-core) or the session could not be opened'
      )
      return undefined
    }
    let stop: PropagationStop
    try {
      stop = await propagateTraceContextViaCdp(
        session,
        origins,
        () => this.#attemptContext(),
        (level, message) => log[level](message)
      )
    } catch (err) {
      await detachQuietly(session)
      throw err
    }
    return async (options) => {
      try {
        await withTimeout(
          stop(options),
          PROPAGATION_TIMEOUT_MS,
          undefined,
          () =>
            log.debug('otel.propagateTo: a CDP intercept did not stop in time')
        )
      } finally {
        if (!options?.sessionGone) {
          await detachQuietly(session)
        }
      }
    }
  }

  async #removePropagation() {
    await withTimeout(
      (this.#propagationArm ?? Promise.resolve()).catch(() => undefined),
      PROPAGATION_TIMEOUT_MS,
      undefined,
      () =>
        log.debug(
          'otel.propagateTo: an intercept still arming was not awaited at teardown'
        )
    )
    this.#propagationGeneration++
    await this.#stopPropagation()
  }

  #retirePropagation(stop?: PropagationStop, options?: PropagationStopOptions) {
    Promise.resolve()
      .then(() => stop?.(options))
      .catch((err) =>
        log.debug(
          `otel.propagateTo: a superseded intercept was not removed (${errorMessage(err)})`
        )
      )
  }

  async #stopPropagation() {
    const stop = this.#propagationStop
    this.#propagationStop = undefined
    try {
      await withTimeout(
        stop?.() ?? Promise.resolve(),
        PROPAGATION_TIMEOUT_MS,
        undefined,
        () => log.debug('otel.propagateTo: an intercept did not stop in time')
      )
    } catch (err) {
      log.warn(
        `otel.propagateTo: removing its intercept failed (${errorMessage(err)})`
      )
    }
  }

  #attemptContext() {
    const uid = this.#attemptUid
    const ids =
      uid === undefined ? undefined : this.#attemptTracker.latestTraceFor(uid)
    return ids && attemptTraceContext(ids)
  }

  // A reloaded session needs its own intercept; the count lives on the process's one responder.
  async #armReplay(browser: WebdriverIO.Browser, capturer: SessionCapturer) {
    if (browser.isBidi) {
      capturer.networkReplay = await startNetworkReplay(
        async () => wdioInterceptTransport(browser),
        (level, message) => log[level](message),
        false,
        replaysPageLoads(browser.capabilities),
        capturer.replayedRequests
      )
    }
  }

  /** Cucumber hook: records feature-file boundaries and tags commands with a stable testUid. */
  beforeScenario(world?: {
    pickle?: { uri?: string; name?: string; astNodeIds?: readonly string[] }
  }) {
    this.resetStack()
    this.#captureSpecExpect()
    this.#currentTestStartWallTime = Date.now()
    this.#sessionCapturer?.networkReplay?.startTest()
    this.#awaitingInitialCapture = true
    this.#initialCaptureAttempts = 0
    this.#currentStepIndex = 0
    this.#currentStepUid = undefined

    const featureFile = world?.pickle?.uri
    const scenarioName = world?.pickle?.name
    // Derived before recording the boundary so `test` granularity keys the
    // slice on the same uid the metadata map uses.
    const uid =
      featureFile && scenarioName
        ? cucumberScenarioUid(
            featureFile,
            scenarioName,
            world?.pickle?.astNodeIds
          )
        : undefined

    this.#slices.recordBoundary(featureFile, uid)

    // ── Test identity for command tagging ──
    if (uid && scenarioName && featureFile) {
      this.#currentTestUid = uid
      this.#attemptUid = uid
      this.#attemptTracker.recordStart(uid, featureFile)
      this.#testMetadata.set(uid, {
        title: scenarioName,
        specFile: featureFile,
        startTime: Date.now()
      })
    }
  }

  /** Mocha/Jasmine hook: the beforeScenario equivalent for file-based specs. */
  beforeTest(test?: HookTest, context?: unknown) {
    this.resetStack()
    this.#captureSpecExpect()
    this.#currentTestStartWallTime = Date.now()
    this.#sessionCapturer?.networkReplay?.startTest()
    this.#awaitingInitialCapture = true
    this.#initialCaptureAttempts = 0

    // Derived before the boundary so `test` granularity keys the slice on the metadata-map uid.
    const testTitle = test?.fullTitle || test?.title
    const uid = hookTestUid(test, context)

    this.#slices.recordBoundary(test?.file, uid)

    if (uid && testTitle) {
      this.#currentTestUid = uid
      this.#attemptUid = uid
      this.#attemptTracker.recordStart(uid, test?.file)
      this.#testMetadata.set(uid, {
        title: testTitle,
        specFile: test?.file ?? '',
        startTime: Date.now()
      })
    }
  }

  // Tag the scenario's commands with a stable per-step uid so the trace nests
  // them under the step (Scenario→Step; no feature ancestry is recorded). The uid combines the scenario
  // uid with a per-scenario counter, so repeated step text can't collide.
  beforeStep(step?: { text?: string; keyword?: string }) {
    if (!this.#currentTestUid) {
      return
    }
    this.#currentStepIndex += 1
    const uid = stepMetadataUid(this.#currentTestUid, this.#currentStepIndex)
    const title =
      [step?.keyword, step?.text].filter(Boolean).join('').trim() ||
      `Step ${this.#currentStepIndex}`
    this.#currentStepUid = uid
    this.#testMetadata.set(uid, {
      title,
      specFile: this.#testMetadata.get(this.#currentTestUid)?.specFile ?? ''
    })
  }

  // afterStep fires right after each step, so the failing assertion lands next
  // to the step's actions rather than after reloadSession at scenario end.
  async afterStep(
    step?: { id?: string },
    scenario?: { steps?: readonly { id?: string }[] },
    result?: { error?: unknown; passed?: boolean }
  ) {
    await this.#closeOpenRows(result?.error, Date.now())
    // Before the step is cleared, so a plain-value matcher's row nests in its step.
    await this.#assertionTracker.handleOutcome(result?.error)
    this.#currentStepUid = undefined
    // Cucumber runs AfterStep hooks before the user's After hooks, which can end
    // or reload the session, so the page the scenario ended on is captured here:
    // at its last step, or at a failed one, after which the rest are skipped.
    const steps = scenario?.steps
    const lastStep =
      step?.id !== undefined && steps?.[steps.length - 1]?.id === step.id
    if (lastStep || result?.error !== undefined || result?.passed === false) {
      await this.#finalizePerScenario()
    }
  }

  /** Stamp final state + the tracker's 0-based attempt onto the test's metadata
   *  entry, so the entry and the manifest's attempt record name the same attempt. */
  #stampOutcome(
    uid: string,
    result: TestOutcomeResult | undefined,
    endTime: number
  ): void {
    const attempt = this.#attemptTracker.attemptFor(uid)
    stampTestState(this.#testMetadata, uid, result, attempt, endTime)
    // Feed the per-attempt ledger so session/spec retention sees this attempt's
    // real outcome, not just the final state that overwrites #testMetadata.
    const metadata = this.#testMetadata.get(uid)
    this.#attemptTracker.recordOutcome(
      uid,
      metadata?.state,
      metadata?.error,
      endTime
    )
  }

  async afterScenario(
    world?: {
      pickle?: { uri?: string; name?: string; astNodeIds?: readonly string[] }
    },
    result?: TestOutcomeResult
  ) {
    // Read before the hook settle below, which is the service's teardown, not the scenario's.
    const endTime = Date.now()
    this.#attemptUid = undefined
    await this.#orderedReplay.endTest(this.#sessionCapturer, () =>
      this.#drainPage()
    )
    await this.#closeOpenRows(result?.error, endTime)
    const { uri, name, astNodeIds } = world?.pickle ?? {}
    const uid =
      uri && name ? cucumberScenarioUid(uri, name, astNodeIds) : undefined
    if (uid) {
      // WDIO's cucumber result.duration is only the nanos field of the worst step's
      // Duration (seconds dropped), not the scenario's span, so wall time stands in.
      this.#stampOutcome(
        uid,
        result && { ...result, duration: undefined },
        endTime
      )
    }
    await this.#finalizePerScenario()
    await this.#emitTestArtifacts(uid, isFailedResult(result))
  }

  async afterTest(
    test?: HookTest,
    context?: unknown,
    result?: TestOutcomeResult
  ) {
    const endTime = Date.now()
    this.#attemptUid = undefined
    await this.#orderedReplay.endTest(this.#sessionCapturer, () =>
      this.#drainPage()
    )
    await this.#closeOpenRows(result?.error, endTime)
    await this.#assertionTracker.handleOutcome(result?.error)
    const uid = hookTestUid(test, context)
    if (uid) {
      this.#stampOutcome(uid, result, endTime)
    }
    await this.#finalizePerScenario()
    await this.#emitTestArtifacts(uid, isFailedResult(result))
  }

  /** At test end, while the per-test hook is still open: eager-flush this test's
   *  slice (so it captures the final snapshot + stamped outcome) and attach the
   *  retained trace to Allure, then capture the per-test screenshot per policy
   *  and attach it too. Each part no-ops when its feature is off. */
  async #emitTestArtifacts(
    uid: string | undefined,
    failed: boolean
  ): Promise<void> {
    // Requests the app made after the test's last command are only in the proxy until drained.
    await this.#nativeNetwork?.forward()
    const attach = await getAllureSink()
    const onLog = (level: 'info' | 'warn', msg: string) => log[level](msg)
    if (uid) {
      const artifact = await this.#slices.flushTest(uid)
      if (artifact) {
        await attachTraceArtifact(artifact, attach, onLog)
      }
    }
    // Authoritative attempt for this test (stamped into metadata by
    // #stampOutcome, which ran just before this). Scopes retention + the video
    // filename to this attempt so retries don't overwrite each other.
    const attempt = uid ? this.#testMetadata.get(uid)?.attempt : undefined
    await captureAndAttachScreenshot({
      mode: this.#options.mode,
      granularity: this.#options.traceGranularity,
      policy: this.#options.screenshot,
      failed,
      screenshotBase64: lastRenderedScreenshot(
        this.#actionSnapshots,
        this.#currentTestStartWallTime
      ),
      sessionId: this.#browser?.sessionId,
      outputDir: this.#outputDir,
      testUid: uid,
      attempt,
      attach,
      onArtifact: (a) => this.#artifacts.push(a)
    })
    await this.#screencast.attachTestVideo({
      testUid: uid,
      attempt,
      outcomes: uid ? this.#attemptTracker.forTest(uid, attempt) : [],
      attach
    })
  }

  #captureSpecExpect() {
    wireSpecExpect(this.#options, (cmd) =>
      this.#assertionTracker.recordPlainMatcher(cmd)
    )
  }

  /** expect-webdriverio matcher hooks — delegated to the assertion tracker. */
  beforeAssertion(params: {
    matcherName: string
    expectedValue?: unknown
  }): Promise<void> {
    this.#assertionTracker.beforeAssertion(params)
    // As service work, so the page calls the release makes are not taken for the matcher's own reads.
    return runAsServiceWork(() =>
      this.#orderedReplay.beginAssertion(params.matcherName)
    )
  }

  afterAssertion(params: ExpectAssertion): Promise<void> {
    this.#orderedReplay.endAssertion()
    return this.#assertionTracker.afterAssertion(params)
  }

  /** One drain of the current page, when there is one. */
  #drainPage(): Promise<void> {
    return this.#browser
      ? this.#sessionCapturer.captureTrace(this.#browser)
      : Promise.resolve()
  }

  /** Drains until the page's resource reads finish; true when any drain since the last action anchored a new document. */
  async #settlePageResources(browser: WebdriverIO.Browser): Promise<boolean> {
    const capturer = this.#sessionCapturer
    let navigated = capturer.replacedDocumentInLastDrain
    await capturer.pageResourceStore.settle(async () => {
      await capturer.captureTrace(browser, true)
      navigated ||= capturer.replacedDocumentInLastDrain
    })
    return navigated
  }

  async #finalizePerScenario() {
    if (!capturesTrace(this.#options.mode) || !this.#browser) {
      return
    }
    const { lastAction, sessionId } = this.#finalCaptureTarget()
    // A hook that reloaded or ended the session after that action (an After or
    // afterEach hook's reloadSession) leaves a blank page in its place.
    if (sessionId !== undefined && this.#browser.sessionId !== sessionId) {
      log.info(
        'The session was replaced after the last action, so its page is not captured again'
      )
      return
    }
    // Drain the collector one final time while the session is still alive, so the
    // DOM the LAST command produced is recorded — a closing navigation (e.g. a
    // logout landing back on the login page) fires no subsequent beforeCommand,
    // which is where every other drain happens, so its destination DOM would
    // otherwise never be captured before teardown. forceAnchor: the destination's
    // async initial anchor may not have run yet, so anchor it synchronously here.
    await this.#sessionCapturer.captureTrace(this.#browser, true)
    const navigated = await this.#settlePageResources(this.#browser)
    // Named after the action it captures, because that is what it is: every
    // other row's result comes from the NEXT action's pre-capture, so the last
    // action's has no successor and this is the only capture of it. A session
    // that ran no action names it FINAL_SNAPSHOT_COMMAND, which the per-test
    // screenshot reads as "post-teardown frame, do not use".
    // A session with no action has no timestamp of its own to key on, so its
    // frame is recognised by the marker instead — otherwise `Date.now()` differs
    // between the per-test finalize and `after()` and both capture.
    const command = lastAction?.command ?? FINAL_SNAPSHOT_COMMAND
    const timestamp = lastAction?.timestamp ?? Date.now()
    // `after()` finalizes once more at session end, for the standalone path that
    // has no per-test hook. On a framework run the test that just ended has
    // already recorded this slot, and the driver would return the same page a
    // second time — capture only when it is still empty. Compared against the
    // tracked slot rather than a scan of #actionSnapshots (see #finalizedSlot):
    // a scan also matched an assertion row sharing the last action's timestamp,
    // whose capture shows the post-action state and is kept by the
    // richest-screenshot merge below anyway.
    const slot = this.#finalizedSlot
    const alreadyCaptured = lastAction
      ? slot?.command === lastAction.command &&
        slot?.timestamp === lastAction.timestamp
      : slot?.command === FINAL_SNAPSHOT_COMMAND
    if (!alreadyCaptured) {
      const browser = this.#browser
      const snap = await runAsServiceWork(async () => {
        await settleAfterLastAction(
          browser,
          navigated,
          this.#sessionCapturer.currentContext
        )
        return captureActionSnapshot(
          browser,
          command,
          timestamp,
          this.#sessionCapturer.currentContext,
          'final'
        )
      })
      if (snap) {
        // Stamped at the last action's own timestamp, where an assertion row can
        // have captured too, and resources are named by timestamp — keep only the
        // richer screenshot so a blank end-of-scenario frame cannot clobber it.
        upsertRichestSnapshot(this.#actionSnapshots, snap)
        this.#finalizedSlot = { command, timestamp }
        this.#lastFinalSnapshot = snap
        this.#userCommandsSinceFinal = 0
      }
    }
  }

  /** The action the final capture is of, and the session it ran on: the test's last page-changing action, or its last action of any kind when it changed no page. */
  #finalCaptureTarget(): {
    lastAction?: { command: string; timestamp: number }
    sessionId?: string
  } {
    const lastChange = this.#lastCommandWhere(
      (command) => !skipsCapture(command)
    )
    if (lastChange && lastChange.timestamp >= this.#currentTestStartWallTime) {
      return { lastAction: lastChange, sessionId: this.#lastChangeSessionId }
    }
    return {
      lastAction: this.#lastAction(),
      sessionId: this.#lastActionSessionId
    }
  }

  /** A command a snapshot can be attributed to: mapped (so it has a row to
   *  render on) and not internal (several of those ARE mapped — getTitle,
   *  getUrl, execute — and a snapshot stamped at one would sit at a timestamp
   *  no row owns). Both the capture gate and `#lastAction` ask this. */
  #isActionCommand(command: string): boolean {
    return (
      Boolean(mapCommandToAction(command)) &&
      !INTERNAL_COMMANDS.includes(command)
    )
  }

  /** The last action a capture can be attributed to. Scans rather than tracks a
   *  pointer: the log is run-long and never reset per test, so the scan
   *  self-scopes, and a slot already filled at its own boundary converges on
   *  `alreadyCaptured`. */
  #lastAction(): { command: string; timestamp: number } | undefined {
    return this.#lastCommandWhere(() => true)
  }

  #lastCommandWhere(
    predicate: (command: string) => boolean
  ): { command: string; timestamp: number } | undefined {
    const commands = this.#sessionCapturer.commandsLog
    for (let i = commands.length - 1; i >= 0; i--) {
      const cmd = commands[i]!
      if (this.#isActionCommand(cmd.command) && predicate(cmd.command)) {
        return cmd
      }
    }
    return undefined
  }

  /** Before the outcome marks a row and the slice is flushed, so a wait or page load carries the failure rather than its last poll. */
  async #closeOpenRows(error: unknown, endedAt: number) {
    if (!(await this.#hooksInFlight.settled(HOOKS_SETTLE_TIMEOUT_MS))) {
      log.warn(
        `a command hook was still running ${HOOKS_SETTLE_TIMEOUT_MS} ms after its test ended`
      )
    }
    for (const id of this.#commandStack.takeOpenRows()) {
      this.#sessionCapturer.closeOpenRow(id, error, endedAt)
    }
  }

  private resetStack() {
    this.#commandStack.reset()
    // No command is in flight after a reset; without this a window stranded by a
    // spec boundary would keep dropping frames until its bound expired.
    this.#closeCommandWindow?.()
    this.#closeCommandWindow = undefined
    this.#assertionTracker.reset()
    this.#sessionCapturer.resetLastSelector()
    this.#sessionCapturer.resetRetryTracker()
    clearReadValues()
  }

  /** Sends a wait whose frame was just pushed onto `frames` as its running row, so the commands it issues nest under it. */
  #openIfWait(frame: CommandFrame, args: unknown[], frames: CommandFrame[]) {
    const { command } = frame
    if (!isWaitCommand(command)) {
      return
    }
    const id = this.#sessionCapturer.openWait({
      command,
      args,
      timestamp: frame.startTimestamp,
      startTime: frame.startTimestamp,
      callSource: frame.callSource,
      testUid: this.#currentTestUid,
      stepUid: this.#currentStepUid,
      ...(this.#commandStack.parentId === undefined
        ? {}
        : { parentId: this.#commandStack.parentId })
    })
    this.#commandStack.open(frame, id, frames, args)
    // WDIO calls the command with this same array: the condition then runs in the wait's context, so an `expect` it polls nests here.
    if (command === 'waitUntil' && typeof args[0] === 'function') {
      args[0] = withinWaitCondition(args[0] as (...a: unknown[]) => unknown, id)
    }
  }

  /** Shows a page-changing command in the live dashboard as soon as it starts: it waits on the page, which can take seconds. */
  #openIfPageChange(frame: CommandFrame, args: unknown[]) {
    if (
      !startsBackend(this.#options.mode) ||
      !PAGE_TRANSITION_COMMANDS.includes(frame.command) ||
      isWaitCommand(frame.command)
    ) {
      return
    }
    frame.rowId = this.#sessionCapturer.openCommand({
      command: frame.command,
      args,
      timestamp: frame.startTimestamp,
      startTime: frame.startTimestamp,
      callSource: frame.callSource,
      testUid: this.#currentTestUid,
      stepUid: this.#currentStepUid
    })
  }

  /** Pushes the frame of a command that will be a row, opening it when it is a wait; true for a top-level user command. */
  #enterCommand(
    command: string,
    args: string[],
    issuedByService: boolean
  ): CommandFrame | undefined {
    // Process-wide, and the capturer's own stack reads still depend on it.
    Error.stackTraceLimit = 20
    const source = specFrameBelow(
      DevToolsHookService.prototype.beforeCommand,
      isUserSpecFile
    )
    // A matcher's value-read (getText/isExisting) is captured normally like any
    // command; afterAssertion later folds it into the expect.<matcher> row (see
    // coalesceAssertionIntoLastRead), so no suppression window is needed here.
    const parentId = this.#commandStack.parentId
    const entered = this.#commandStack.enter(
      command,
      args,
      source ? resolveCallSourceFromFrame(source) : undefined,
      Boolean(source),
      issuedByService
    )
    if (entered) {
      this.#openIfWait(entered.frame, args, entered.frames)
      if (parentId === undefined) {
        this.#openIfPageChange(entered.frame, args)
      }
    }
    return parentId === undefined ? entered?.frame : undefined
  }

  // Not `async`: WDIO skips every command's hooks while any hook is running, so a hook that settles even a tick later
  // than before widens the window in which a concurrent command's hooks are dropped.
  beforeCommand(command: string, args: string[]): Promise<void> {
    const issuedByService = isServiceWork()
    return this.#hooksInFlight.track(
      runAsServiceWork(() =>
        this.#beforeCommand(command, args, issuedByService)
      )
    )
  }

  /** In an ordered replay, releases what the recording's page saw before this command; when recording order, notes
   *  where a top-level command falls in its page's order. Undefined when neither applies, so the hook stays
   *  synchronous: a hook that settles even a tick later widens the window in which WDIO drops other hooks. */
  #placeInOrder(
    command: string,
    topFrame: CommandFrame | undefined,
    issuedByService: boolean
  ): Promise<void> | undefined {
    const browser = this.#browser
    const releasing = !issuedByService && orderedReplay() !== undefined
    const marking =
      browser !== undefined &&
      topFrame !== undefined &&
      recordsOrder() &&
      marksCommand(command) &&
      !inPageProbesDeadlock(browser, this.#sessionCapturer.currentContext)
    if (!releasing && !marking) {
      return undefined
    }
    return (async () => {
      if (releasing) {
        await this.#orderedReplay.beforeCommand(command, topFrame !== undefined)
      }
      if (marking && topFrame) {
        topFrame.pageSeq = await readOrderMark(browser)
      }
      // The command starts once its place is taken: after what an ordered replay released, and after the mark read when
      // recording, so an answer that came in before the mark ends before the row in both runs.
      if (topFrame) {
        topFrame.startTimestamp = Date.now()
        const rowId = this.#commandStack.openRowOf(topFrame)
        if (rowId !== undefined) {
          this.#sessionCapturer.restartOpenRow(rowId, topFrame.startTimestamp)
        }
      }
    })()
  }

  async #beforeCommand(
    command: string,
    args: string[],
    issuedByService: boolean
  ) {
    if (!this.#browser || isServiceProbe(command)) {
      return
    }
    // `url` is the one start-of-recording signal every runner reaches (Mocha,
    // Jasmine, Cucumber, standalone), so the video's start marker hangs off it.
    if (command === 'url') {
      this.#screencast.markStart()
      this.#sessionCapturer.sendUpstream('metadata', { url: args[0] })
    }
    if (!observesPage(this.#options.mode)) {
      return
    }
    this.#typedInput.read(this.#browser, command, args)
    // Holds the filmstrip poll off the driver for the whole command (see
    // driver-activity.ts); opened before the pre-action probes so it spans them.
    // Not for an injection call: #afterCommand skips those before closing, so
    // the window would hold the gate to its bound and drop the user command's.
    if (!this.#injecting) {
      this.#closeCommandWindow?.()
      this.#closeCommandWindow = beginDriverCommand(command)
    }
    // Synchronous, and settled BEFORE any await below: afterCommand pops exactly
    // what this pushed, so a push stranded behind an await would let a same-tick
    // afterCommand miss the frame.
    const topFrame = this.#enterCommand(command, args, issuedByService)
    const topLevelUserCommand = topFrame !== undefined
    const placing = this.#placeInOrder(command, topFrame, issuedByService)
    if (placing) {
      await placing
    }
    // Flush the outgoing page's buffered mutations (e.g. field edits from prior
    // fills — value/checked changes fire no page transition) BEFORE a navigating
    // command discards its collector, else the replay shows empty inputs. Runs
    // in live mode too: navigation drops the old document's collector, so the
    // post-navigation afterCommand drain would hit the fresh page and lose them.
    if (PAGE_TRANSITION_COMMANDS.includes(command)) {
      await this.#sessionCapturer.captureTrace(this.#browser)
    }
    // Pre-action capture: the state this action runs against, which is the state
    // the previous action left behind. Taken HERE, before the command is issued,
    // because that is the one moment the driver is guaranteed idle and the app
    // at rest — a capture taken the instant a command returns catches whatever
    // transition it started. Stamped at the previous page-changing command's
    // end (or now, for the first, which makes it the initial frame). Trace mode
    // only.
    //
    // Reads/waits inherit the last page-changing capture; capturing them costs a page-source round trip.
    //
    // Not while a mobile-web Appium session has a document to probe — the
    // re-entrant probes can deadlock a serialising driver (#374). A native
    // session is captured normally.
    if (
      topLevelUserCommand &&
      capturesTrace(this.#options.mode) &&
      this.#browser &&
      !inPageProbesDeadlock(
        this.#browser,
        this.#sessionCapturer.currentContext
      ) &&
      this.#isActionCommand(command) &&
      (!skipsCapture(command) || this.#awaitingInitialCapture)
    ) {
      // Stamped at the previous page-changing command's end so this capture IS that command's
      // result — except across a test boundary, where that slot already holds
      // its own finalize capture and a second frame at the same timestamp lets
      // the richer-screenshot merge replace it (with a reloadSession between
      // the tests, the row then replays the post-reload page). The first
      // capture of a test stamps now instead, the same rule the session's first
      // capture uses to become the initial frame.
      const previousEnd =
        this.#lastCommandWhere((cmd) => !skipsCapture(cmd))?.timestamp ??
        Date.now()
      const snap = await this.#preActionSnapshot(
        this.#browser,
        command,
        previousEnd
      )
      if (snap) {
        upsertRichestSnapshot(this.#actionSnapshots, snap)
      }
      if (
        this.#awaitingInitialCapture &&
        (snap?.screenshot ||
          ++this.#initialCaptureAttempts >= INITIAL_CAPTURE_MAX_ATTEMPTS)
      ) {
        this.#awaitingInitialCapture = false
      }
    }
    this.#countScreenChange(command, issuedByService)
  }

  /** Waits count because they exist to watch the page change underneath. */
  #countScreenChange(command: string, issuedByService: boolean) {
    if (
      !issuedByService &&
      (!skipsCapture(command) || isWaitCommand(command))
    ) {
      this.#userCommandsSinceFinal++
    }
  }

  #forgetFinalFrame() {
    this.#lastFinalSnapshot = undefined
    this.#userCommandsSinceFinal = 0
    this.#endFrameCheckDisabled = false
  }

  /** Reuses the previous test's end frame only when a fresh screenshot matches it.
   *  A failed or missing check turns the check off for the rest of the session. */
  async #preActionSnapshot(
    browser: WebdriverIO.Browser,
    command: string,
    previousEnd: number
  ): Promise<ActionSnapshot | null> {
    const startsTest = previousEnd < this.#currentTestStartWallTime
    const endFrame = this.#lastFinalSnapshot
    if (
      startsTest &&
      isCompleteFrame(endFrame) &&
      this.#userCommandsSinceFinal === 0 &&
      !this.#endFrameCheckDisabled &&
      !sessionHasDocument(
        browser.capabilities,
        this.#sessionCapturer.currentContext
      )
    ) {
      const shot = await takeGuardedScreenshot(browser, command)
      if (shot === endFrame.screenshot) {
        return { ...endFrame, command, timestamp: Date.now() }
      }
      if (!shot) {
        this.#endFrameCheckDisabled = true
        log.warn(
          'end-frame check disabled for this session after a failed guard screenshot; later tests take full captures'
        )
      }
    }
    return captureActionSnapshot(
      browser,
      command,
      startsTest ? Date.now() : previousEnd,
      this.#sessionCapturer.currentContext,
      this.#assertionTracker.matcherPolling ? 'matcher-poll' : 'action'
    )
  }

  afterCommand(
    command: keyof WebDriverCommands,
    args: unknown[],
    result: unknown,
    error?: Error
  ) {
    const issuedByService = isServiceWork()
    if (!issuedByService) {
      this.#orderedReplay.afterCommand(command)
    }
    return this.#hooksInFlight.track(
      runAsServiceWork(() =>
        this.#afterCommand(command, args, result, error, issuedByService)
      )
    )
  }

  async #afterCommand(
    command: keyof WebDriverCommands,
    args: unknown[],
    result: unknown,
    error: Error | undefined,
    issuedByService: boolean
  ) {
    // Pairs with #beforeCommand, which pushes no command frame without observesPage.
    if (!observesPage(this.#options.mode)) {
      return
    }
    // Skip bookkeeping for internal injection calls and the snapshot's own probes
    if (this.#injecting || isServiceProbe(command)) {
      return
    }
    this.#closeCommandWindow?.()
    this.#closeCommandWindow = undefined

    // Record every element resolution, even those below the top-level command
    // boundary — an `expect($('#flash'))` resolves its element inside the
    // matcher, so this is the only place the assertion's target selector is
    // observable (see SessionCapturer.noteResolvedSelector).
    if (
      LOCATOR_COMMANDS.includes(command as string) &&
      typeof args[0] === 'string' &&
      args[0]
    ) {
      this.#sessionCapturer.noteResolvedSelector(args[0])
    }

    const settled = this.#commandStack.settle(command, issuedByService, error)
    if (settled) {
      const { frame, nesting } = settled
      if (this.#browser) {
        const typing = this.#typedInput.settled()
        if (typing) {
          await typing
        }
        const captured = await this.#sessionCapturer.afterCommand(
          this.#browser,
          command,
          frame.attemptArgs ?? args,
          result,
          error,
          frame.callSource,
          frame.startTimestamp,
          this.#currentTestUid,
          this.#currentStepUid,
          nesting,
          frame.pageSeq
        )
        if (this.#isActionCommand(command)) {
          this.#lastActionSessionId = this.#browser.sessionId
          if (!skipsCapture(command)) {
            this.#lastChangeSessionId = this.#browser.sessionId
          }
        }
        // Trace mode captures nothing here: the state this action produced is
        // taken by the NEXT action's pre-capture, when the app has settled.
        if (startsBackend(this.#options.mode)) {
          await this.#drainAfterLiveCommand(command)
        }
        await this.#nativeNetwork?.forward({ throttle: true })
        return captured
      }
    }

    // Re-inject AFTER context-changing commands complete so new documents/frames are instrumented
    if (CONTEXT_CHANGE_COMMANDS.includes(command)) {
      void this.#ensureInjected(`context-change:${command}`)
    }
  }

  /** Live mode has no per-action DOM snapshot (that's trace mode), so the
   *  dashboard's replay is only as fresh as the last drain. Field edits fire no
   *  page transition, so without this every action between two navigations
   *  replays the page as it looked at load — an un-filled form after setValue.
   *  Page-transition commands already drain inside the capturer, and resolving
   *  a locator can't change the DOM — skipping both keeps the added round trips
   *  to the commands that can actually move the page (which matters: capture
   *  traffic is what triggers the Chrome 150 headless input regression). */
  async #drainAfterLiveCommand(command: keyof WebDriverCommands) {
    // No native check: `captureTrace` owns that now, so this only decides
    // which COMMANDS warrant a drain.
    if (
      !this.#browser ||
      PAGE_TRANSITION_COMMANDS.includes(command) ||
      LOCATOR_COMMANDS.includes(command)
    ) {
      return
    }
    await this.#sessionCapturer.captureTrace(this.#browser)
  }

  /**
   * after hook is triggered at the end of every worker session, therefore
   * we can use it to write all trace information to a file. `trace` mode
   * writes the shareable trace.zip (opened via `pnpm show-trace`); `live`
   * mode streams to the dashboard over WS and persists nothing to disk.
   */
  async after() {
    if (!this.#browser) {
      return
    }

    try {
      // The last action's result is captured by the NEXT action's pre-capture, so
      // a session that ends without one — a standalone run has no per-test hook to
      // finalize on — would lose it. A framework run has already finalized per
      // test; there this only re-captures the same timestamp and merges.
      await this.#finalizePerScenario()
      await this.#nativeNetwork?.forward()

      // Stop and encode the screencast for the current session.
      await this.#screencast.finalize(this.#browser.sessionId)

      await finalizeTraceExport(this.#traceContext(this.#browser))
      // A kept session (watch mode, warm reruns) outlives this worker; an intercept left on it would hold the next run's requests.
      await stopNetworkReplay((level, message) => log[level](message))
    } finally {
      await this.#removePropagation()
    }
    // Its collector preload too: each new document runs every preload still registered, and the first collector stays.
    await this.#sessionCapturer.removePreload(this.#browser)

    // Clean up console patching
    this.#sessionCapturer.cleanup()
    this.#announceTraces()
    // Last, once everything above has cleaned up: a kept session is reused only after a run that got here.
    await reportKeptSessionClean()
  }

  /** WDIO configs usually run at `logLevel: 'warn'`, hiding core's info line; printed after cleanup so it never lands in a trace's console. */
  #announceTraces() {
    for (const { kind, path, retained } of this.#artifacts) {
      if (kind === 'trace' && retained && path) {
        process.stdout.write(`DevTools trace saved to ${path}\n`)
      }
    }
  }

  /**
   * Called by WebdriverIO after browser.reloadSession() completes. The old
   * session (and its CDP connection) is destroyed at this point, so both the
   * page instrumentation and the screencast have to be re-armed for the new one.
   */
  async onReload(oldSessionId: string, _newSessionId: string) {
    // reloadSession starts a fresh session with no preload script (BiDi preload
    // scripts are per-session), so DOM-mutation capture would silently stop
    // after the first session — every post-reload scenario would replay the
    // prior session's last DOM. Re-arm capture for the new session here,
    // independent of screencast, so it runs before that early-returns.
    this.#sessionCapturer.resetScriptInjection()
    this.#forgetFinalFrame()
    if (this.#browser && observesPage(this.#options.mode)) {
      const browser = this.#browser
      await runAsServiceWork(() => prepareReplaySession(browser))
    }
    await this.#ensureInjected('reloadSession')
    if (this.#browser?.isBidi && observesPage(this.#options.mode)) {
      await subscribeResponseStarted(this.#browser)
    }
    await this.#nativeNetwork?.start(this.#browser)
    await restartBidiCapture(this.#browser)
    if (this.#browser && this.#canPropagate(this.#browser)) {
      const propagating = Boolean(this.#propagateTo()?.length)
      if (propagating) {
        this.#retirePropagation(this.#propagationStop, { sessionGone: true })
        this.#propagationGeneration++
        this.#reloadGeneration = this.#propagationGeneration
        this.#propagationStop = undefined
        this.#propagationArm = undefined
      }
      await this.#armReplay(this.#browser, this.#sessionCapturer)
      if (propagating) {
        await this.#armPropagation(this.#browser, this.#sessionCapturer)
      }
    }

    await this.#screencast.handleReload(oldSessionId)
  }

  /**
   * Resolves the directory where devtools output files (trace JSON, video WebM)
   * should be written.
   *
   * WDIO-specific quirk: `wdio.conf.ts`'s `outputDir` (or the auto-set
   * `rootDir`) is the authoritative location — both are honored as-is via
   * `userConfiguredDir`, bypassing the test-file fallback. This preserves
   * the long-standing WDIO behavior of writing files next to the config.
   * Falls back to `process.cwd()`.
   *
   * NOTE: Avoid setting `outputDir` in wdio.conf just to fix the output path
   * — doing so redirects WDIO worker logs to files and silences the terminal.
   * Rely on `rootDir` instead (it is set automatically by WDIO).
   */
  get #outputDir(): string {
    const opts = this.#browser?.options as
      { outputDir?: string; rootDir?: string } | undefined
    return resolveServiceOutputDir(opts ?? {})
  }

  #warnManifestOverride(options: ServiceOptions) {
    if (
      options.mode === 'trace' &&
      options.otel !== undefined &&
      options.emitArtifactsManifest === false
    ) {
      log.warn('emitArtifactsManifest: false is ignored because otel is set')
    }
  }

  /**
   * Synchronous injection that blocks until complete
   */
  async #injectScriptSync(browser: WebdriverIO.Browser) {
    if (!browser.isBidi) {
      throw new SevereServiceError(
        `Can not set up devtools for session with id "${browser.sessionId}" because it doesn't support WebDriver Bidi`
      )
    }

    // Ahead of the collector's preload, which reads the replay's guard and switch at document start.
    await runAsServiceWork(() => prepareReplaySession(browser))
    await this.#sessionCapturer.injectScript(getBrowserObject(browser))
    log.info('✓ Devtools preload script active')
  }

  async #ensureInjected(reason: string) {
    // Keep this for re-injection after context changes
    if (
      !this.#browser ||
      this.#injecting ||
      !observesPage(this.#options.mode)
    ) {
      return
    }
    try {
      this.#injecting = true
      await this.#sessionCapturer.injectScript(getBrowserObject(this.#browser))
    } catch (err) {
      // Not recoverable here, and silence would mean losing DOM capture for the
      // rest of the session with no symptom other than a stale replay. The
      // per-drain recovery in core is the safety net for the current document.
      log.error(`[inject] failed (reason=${reason}): ${errorMessage(err)}`)
    } finally {
      this.#injecting = false
    }
  }
}
