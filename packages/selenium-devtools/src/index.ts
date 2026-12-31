// @wdio/selenium-devtools — runner-agnostic Selenium WebDriver adapter.
// Side-effect import that patches selenium-webdriver and starts the backend.

import './setupConsole.js'
import logger from '@wdio/logger'
import { startDetachedBackend } from './helpers/detachedBackend.js'
import { dashboardProfile, openDashboard } from './helpers/dashboardLauncher.js'
import {
  joinSharedDashboard,
  publishSharedDashboard,
  runnerPid
} from './helpers/sharedDashboard.js'
import { getDriverOriginals } from './driverPatcher.js'
import {
  handleActionsPerformed,
  handleOnCommand
} from './helpers/commandPostActions.js'
import { logConfigSummary } from './helpers/configSummary.js'
import { ScreencastSettings } from './helpers/screencast-options.js'
import {
  assertDevToolsMode,
  ignoredOptionsWarning,
  liveMcpLines,
  RUNNER_ENV,
  startsBackend,
  observesPage,
  WS_SCOPE,
  type RunPlanWsPayload
} from '@wdio/devtools-shared'
import { registerProcessHooks } from './helpers/processHooks.js'
import { readPageOrder } from './order-mark.js'
import { patchSelenium } from './driverPatcher.js'
import { ensureBidiCapability, ensureHeadlessChrome } from './bidi.js'
import type { SessionCapturer } from './session.js'
import type { TestReporter } from './reporter.js'
import type { SuiteManager } from './helpers/suiteManager.js'
import type { TestManager } from './helpers/testManager.js'
import { shareRunnerArgv } from './helpers/runner-argv.js'
import { RerunManager } from './rerunManager.js'
import type { ScreencastRecorder } from './screencast.js'
import {
  onDriverCreated as sessionOnDriverCreated,
  onDriverEnd as sessionOnDriverEnd,
  onSessionEnd as sessionOnSessionEnd,
  setPluginRef,
  recordTraceBoundary,
  flushCurrentTestTrace,
  settlePageResources
} from './session-lifecycle.js'
import { captureFinalFrame } from './helpers/finalFrame.js'
import type { SpecRange, TraceArtifact } from '@wdio/devtools-core'
import { DEFAULT_TRACE_RESOURCES } from '@wdio/devtools-shared'
import {
  startTest as tmStartTest,
  endTest as tmEndTest,
  startScenario as tmStartScenario,
  endScenario as tmEndScenario,
  flushPendingTestActions as tmFlushPendingTestActions,
  ensureRunnerlessTracking,
  buildStartTestMeta,
  type StartTestMeta,
  type StartScenarioMeta,
  type PendingTestAction
} from './test-management.js'
import type { PluginInternals } from './plugin-internals.js'
import {
  detectOwnVersion,
  detectRunner,
  detectSeleniumVersion
} from './helpers/runtime.js'
import { findFreePort } from './helpers/utils.js'
import {
  applyConfigureOptions,
  serverLock
} from './helpers/configure-options.js'
import { noteTypedIntoElement } from './helpers/typed-input.js'
import {
  configureInputMasking,
  configureOrderRecording,
  endReplayedTest,
  configureSecretRedaction,
  RetryTracker,
  errorMessage,
  requestsInterceptedNetwork,
  resolveRunId
} from '@wdio/devtools-core'
import { SeleniumTestArtifacts } from './test-artifacts.js'
import { claimMochaRootHooks, tryRegisterRunnerHooks } from './runnerHooks.js'
import { patchNodeAssert, toCapturedCommand } from './assertPatcher.js'
import { captureAssertionLibraries } from './assertion-libraries.js'
import {
  BACKEND_READY_TIMEOUT_MS,
  REUSE_ENV,
  TEST_STATE,
  NAVIGATION_COMMANDS
} from './constants.js'
import {
  type ActionSnapshot,
  type CapturedCommand,
  type DevToolsOptions,
  type MochaRootHooks,
  type RunnerHookCallbacks,
  type ScreencastFrame,
  type SeleniumDriverLike,
  type TestStats
} from './types.js'

const log = logger('@wdio/selenium-devtools')

const PLUGIN_VERSION = detectOwnVersion()
const DETECTED_RUNNER = detectRunner()
shareRunnerArgv()
const SELENIUM_VERSION = detectSeleniumVersion() ?? 'unknown'

log.info(`@wdio/selenium-devtools v${PLUGIN_VERSION} loaded`)
log.info(`Workspace: ${process.cwd()}`)
log.info(`Detected runner: ${DETECTED_RUNNER}`)
log.info(`Detected selenium-webdriver: v${SELENIUM_VERSION}`)

class SeleniumDevToolsPlugin {
  #options: Required<
    Omit<
      DevToolsOptions,
      'rerunCommand' | 'screencast' | 'emitArtifactsManifest' | 'parallel'
    >
  > & {
    rerunCommand?: string
    parallel?: number
    headless: boolean
    // Optional (not defaulted): undefined defers to Allure auto-detection at
    // finalize time (globalThis.allureTestRuntime), matching WDIO's tristate.
    emitArtifactsManifest?: boolean
  }
  #sessionCapturer?: SessionCapturer
  #testReporter?: TestReporter
  #suiteManager?: SuiteManager
  #testManager?: TestManager
  #rerunManager: RerunManager
  #backendStarted = false
  #backendStartPromise?: Promise<void>
  #driver?: SeleniumDriverLike
  #isReuse = false
  // Coalesce internal retries: same {command,args,src} replaces prior entry.
  #retryTracker = new RetryTracker()
  #screencast?: ScreencastRecorder
  #screencastSettings: ScreencastSettings
  #actionSnapshots: ActionSnapshot[] = []
  #snapshotCaptures: Promise<void>[] = []
  #sessionId?: string
  #uiUrlOpened = false
  #testFilePath?: string
  #keepAliveTimer?: ReturnType<typeof setInterval>
  #uiReadyPromise?: Promise<void>
  // First it() body fires before onDriverCreated's async setup completes —
  // buffer startTest/endTest until testManager exists.
  #pendingTestActions: PendingTestAction[] = []
  // Cucumber Before fires before the driver-build Before — stash and replay.
  #pendingScenario: {
    name: string
    file?: string
    callSource?: string
    featureName?: string
    featureCallSource?: string
  } | null = null

  /** Index ranges into the session capturer's flat arrays, one per spec file. */
  #specRanges: SpecRange[] = []

  /** Set of spec files already flushed to disk. */
  #flushedSpecs = new Set<string>()

  /** In-flight per-test eager flushes (test granularity), awaited at finalize. */
  #traceFlushes: Promise<unknown>[] = []

  /** Every trace/video artifact seen this run (retained or not), for the
   *  end-of-run artifacts manifest. Populated via the context's onArtifact. */
  #artifacts: TraceArtifact[] = []

  /** Filmstrip frames accumulated across drivers, appended at each driver end
   *  before the recorder is nulled so the finalize context is never blank. */
  #filmstripFrames: ScreencastFrame[] = []

  /** Wall-clock ms at the current test/scenario start — the lower bound of that
   *  test's video frame window and screenshot lookup (per-test slicing). */
  #currentTestStartWallTime = Date.now()

  /** Per-test artifact emit (trace-slice attach + screenshot + video); owns its
   *  own lazily-resolved Allure attach sink. */
  #testArtifacts = new SeleniumTestArtifacts()

  constructor(options: DevToolsOptions = {}) {
    assertDevToolsMode(options.mode)
    this.#options = {
      port: options.port ?? 3000,
      hostname: options.hostname ?? 'localhost',
      openUi: options.openUi ?? true,
      captureScreenshots: options.captureScreenshots ?? true,
      captureAssertions: options.captureAssertions ?? true,
      recordOrder: options.recordOrder ?? false,
      mcp: options.mcp ?? false,
      parallel: options.parallel,
      watch: options.watch ?? true,
      rerunCommand: options.rerunCommand,
      headless: options.headless ?? false,
      mode: options.mode ?? 'live',
      traceFormat: options.traceFormat ?? 'zip',
      traceGranularity: options.traceGranularity ?? 'session',
      tracePolicy: options.tracePolicy ?? 'on',
      filmstrip: options.filmstrip ?? true,
      traceResources: options.traceResources ?? DEFAULT_TRACE_RESOURCES,
      screenshot: options.screenshot ?? 'off',
      video: options.video ?? 'off',
      emitArtifactsManifest: options.emitArtifactsManifest,
      maskInputs: options.maskInputs ?? true,
      maskSelectors: options.maskSelectors ?? [],
      secrets: options.secrets ?? []
    }
    this.#applyCapturePolicy()
    const policyWarning = ignoredOptionsWarning(options, this.#options.mode)
    if (policyWarning) {
      log.warn(policyWarning)
    }
    this.#rerunManager = new RerunManager(DETECTED_RUNNER)
    if (options.rerunCommand) {
      this.#rerunManager.configure(options.rerunCommand)
    }
    this.#screencastSettings = new ScreencastSettings(
      options.screencast,
      this.#options.mode
    )
    // Reuse mode: rerun child inherits the parent's backend host/port.
    if (
      process.env[REUSE_ENV.REUSE] === '1' &&
      process.env[REUSE_ENV.HOST] &&
      process.env[REUSE_ENV.PORT]
    ) {
      this.#options.hostname = process.env[REUSE_ENV.HOST]!
      this.#options.port = Number(process.env[REUSE_ENV.PORT])
      this.#isReuse = true
      log.info(
        `♻  Reusing DevTools backend at ${this.#options.hostname}:${this.#options.port}`
      )
    }
  }

  #configSummaryLogged = false
  #logConfigSummary() {
    if (this.#configSummaryLogged) {
      return
    }
    this.#configSummaryLogged = true
    logConfigSummary({
      openUi: this.#options.openUi,
      headless: this.#options.headless,
      captureScreenshots: this.#options.captureScreenshots,
      rerunCommand: this.#options.rerunCommand,
      screencast: this.#screencastSettings.effective,
      rerunManager: this.#rerunManager
    })
  }

  async ensureBackendStarted(): Promise<void> {
    if (this.#backendStarted) {
      return
    }
    if (this.#backendStartPromise) {
      return this.#backendStartPromise
    }
    this.#backendStartPromise = (async () => {
      let shared: string | undefined
      try {
        this.#logConfigSummary()
        if (!startsBackend(this.#options.mode)) {
          log.info(
            `${this.#options.mode} mode — skipping backend port-bind and UI window`
          )
          this.#backendStarted = true
          return
        }
        shared = this.#isReuse ? undefined : await this.#joinWorkers()
        if (!this.#isReuse) {
          this.#options.port = await findFreePort(
            this.#options.port,
            this.#options.hostname
          )
          log.info('🚀 Starting DevTools backend...')
          const { port } = await startDetachedBackend({
            port: this.#options.port,
            hostname: this.#options.hostname,
            mcp: this.#options.mcp,
            sharedFile: shared
          })
          this.#options.port = port
          const url = `http://${this.#options.hostname}:${this.#options.port}`
          log.info(`✓ Backend ready, DevTools UI: ${url}`)
          // The detached backend's own log goes nowhere, and a log level must not hide how to connect an AI.
          if (this.#options.mcp) {
            process.stdout.write(
              `${liveMcpLines(this.#options.hostname, port).join('\n')}\n`
            )
          }
        }
        this.#backendStarted = true
        // Non-live modes returned early above; only live mode reaches here.
        if (this.#options.openUi && !this.#isReuse) {
          this.#openUiWindow()
        }
        if (shared) {
          publishSharedDashboard(shared, {
            port: this.#options.port,
            runId: resolveRunId(),
            profile: dashboardProfile()
          })
        }
      } catch (err) {
        log.error(`Failed to start backend: ${errorMessage(err)}`)
        // The shared file stays: its backend removes it on exit, and by now another worker may have claimed that name.
      }
    })()
    return this.#backendStartPromise
  }

  /** In a parallel run's worker: joins the dashboard another one started, or returns the file to publish this one's in. */
  async #joinWorkers(): Promise<string | undefined> {
    const runner = runnerPid()
    if (runner === undefined) {
      return undefined
    }
    // Twice what the starting one may take, or a slow start would be given up on.
    const joined = await joinSharedDashboard(
      runner,
      this.#options.hostname,
      2 * BACKEND_READY_TIMEOUT_MS
    ).catch((err) => {
      log.warn(`This worker opens a dashboard of its own: ${errorMessage(err)}`)
      return undefined
    })
    if (!joined || 'file' in joined) {
      return joined?.file
    }
    const { dashboard } = joined
    process.env[RUNNER_ENV.RUN_ID] = dashboard.runId
    this.#options.port = dashboard.port
    this.#isReuse = true
    log.info(`✓ Joined this run's dashboard on port ${dashboard.port}`)
    return undefined
  }

  waitForUiReady(): Promise<void> {
    if (this.#uiReadyPromise) {
      return this.#uiReadyPromise
    }
    if (!this.#options.openUi || !startsBackend(this.#options.mode)) {
      this.#uiReadyPromise = Promise.resolve()
      return this.#uiReadyPromise
    }

    const UI_READY_TIMEOUT_MS = 12000
    this.#uiReadyPromise = (async () => {
      await this.ensureBackendStarted()
      if (!this.#sessionCapturer) {
        return
      }
      log.info('⏳ Waiting for DevTools UI to connect…')
      if (
        await this.#sessionCapturer.awaitClientConnected(UI_READY_TIMEOUT_MS)
      ) {
        log.info('✓ DevTools UI ready — proceeding with tests')
      } else {
        log.warn('DevTools UI did not connect; running the tests without it')
      }
    })()
    return this.#uiReadyPromise
  }

  // Secrets are read only when they changed, so a later configure() call never repeats their warnings.
  #applyCapturePolicy(secretsChanged = true): void {
    configureInputMasking(this.#options)
    configureOrderRecording(this.#options.recordOrder)
    if (secretsChanged) {
      for (const warning of configureSecretRedaction(
        this.#options,
        process.env,
        (message) => log.warn(message)
      )) {
        log.warn(warning)
      }
    }
  }

  configure(opts: DevToolsOptions = {}) {
    assertDevToolsMode(opts.mode)
    if ('rerunCommand' in opts) {
      this.#rerunManager.configure(opts.rerunCommand)
      this.#options.rerunCommand = opts.rerunCommand
    }
    const lock = serverLock({
      isReuse: this.#isReuse,
      backendStarting: this.#backendStartPromise !== undefined
    })
    for (const warning of applyConfigureOptions(this.#options, opts, lock)) {
      log.warn(warning)
    }
    // A preload already registered keeps the policy it was built with; only sessions started after this see a change.
    this.#applyCapturePolicy('secrets' in opts || 'maskInputs' in opts)
    const ignored = ignoredOptionsWarning(opts, this.#options.mode)
    if (ignored) {
      log.warn(ignored)
    }
    this.#screencastSettings.update(opts.screencast, this.#options.mode)
  }

  get options() {
    return this.#options
  }

  // Single internals "bag" — structurally satisfies both lifecycle ctx
  // interfaces. Lifecycle modules cast it to their narrow type at call time.
  #internals: PluginInternals | undefined
  // Declarative accessor map — splitting this purely to satisfy the
  // line-count rule hurts readability; the body is mechanical wiring.
  // eslint-disable-next-line max-lines-per-function
  #getInternals(): PluginInternals {
    if (this.#internals) {
      return this.#internals
    }
    const self = this
    this.#internals = {
      get options() {
        return self.#options
      },
      get screencastOptions() {
        return self.#screencastSettings.effective
      },
      get detectedRunner() {
        return DETECTED_RUNNER
      },
      get rerunTemplate() {
        return self.#rerunManager.rerunTemplate
      },
      get launchCommand() {
        return self.#rerunManager.launchCommand
      },
      get parallelCommand() {
        return self.#rerunManager.parallelCommand
      },
      get isReuse() {
        return self.#isReuse
      },
      get finalized() {
        return self.#finalized
      },
      get retryTracker() {
        return self.#retryTracker
      },
      interceptRequestedFor: (driver: SeleniumDriverLike) =>
        self.#interceptByDriver.get(driver) ?? false,
      get driver() {
        return self.#driver
      },
      set driver(v) {
        self.#driver = v
      },
      get sessionCapturer() {
        return self.#sessionCapturer
      },
      set sessionCapturer(v) {
        self.#sessionCapturer = v
        self.#sendPlan()
      },
      get testReporter() {
        return self.#testReporter
      },
      set testReporter(v) {
        self.#testReporter = v
      },
      get suiteManager() {
        return self.#suiteManager
      },
      set suiteManager(v) {
        self.#suiteManager = v
      },
      get testManager() {
        return self.#testManager
      },
      set testManager(v) {
        self.#testManager = v
      },
      get screencast() {
        return self.#screencast
      },
      set screencast(v) {
        self.#screencast = v
      },
      get sessionId() {
        return self.#sessionId
      },
      set sessionId(v) {
        self.#sessionId = v
      },
      get testFilePath() {
        return self.#testFilePath
      },
      set testFilePath(v) {
        self.#testFilePath = v
      },
      get keepAliveTimer() {
        return self.#keepAliveTimer
      },
      set keepAliveTimer(v) {
        self.#keepAliveTimer = v
      },
      get pendingTestActions() {
        return self.#pendingTestActions
      },
      set pendingTestActions(v) {
        self.#pendingTestActions = v
      },
      get pendingScenario() {
        return self.#pendingScenario
      },
      set pendingScenario(v) {
        self.#pendingScenario = v
      },
      get specRanges() {
        return self.#specRanges
      },
      get flushedSpecs() {
        return self.#flushedSpecs
      },
      get traceFlushes() {
        return self.#traceFlushes
      },
      get artifacts() {
        return self.#artifacts
      },
      get filmstripFrames() {
        return self.#filmstripFrames
      },
      setFinalized: (v) => {
        self.#finalized = v
      },
      get actionSnapshots() {
        return self.#actionSnapshots
      },
      get snapshotCaptures() {
        return self.#snapshotCaptures
      },
      ensureBackendStarted: () => self.ensureBackendStarted(),
      flushPendingTestActions: () => self.#flushPendingTestActions(),
      resetRetryTracker: () => self.#retryTracker.reset(),
      clearKeepAlive: () => self.clearKeepAlive()
    }
    setPluginRef(this.#internals, this)
    return this.#internals
  }

  /** Public API: start a marked test. */
  startTest(name: string, meta: StartTestMeta = {}) {
    this.#startNextFile()
    this.#currentTestStartWallTime = Date.now()
    this.#sessionCapturer?.networkReplay?.startTest()
    tmStartTest(this.#getInternals(), name, meta)
    recordTraceBoundary(this.#getInternals(), meta.file)
  }

  /** One drain of the current page, when a session is open. */
  async #drainPage(): Promise<void> {
    await this.#sessionCapturer?.captureTrace()
  }

  // Async + awaited by the runner's afterEach so the per-test artifact emit
  // (trace slice + screenshot + video attach) completes while the test is still
  // open; otherwise allure closes the test before attachment() runs.
  async endTest(state: TestStats['state'] = 'passed', error?: string) {
    await endReplayedTest(this.#sessionCapturer, () => this.#drainPage())
    await this.#sessionCapturer?.settleRowShots()
    const ended = this.#testManager?.getCurrentTest() ?? null
    tmEndTest(this.#getInternals(), state, error)
    await settlePageResources(this.#getInternals())
    await captureFinalFrame(this.#getInternals())
    const flushed = flushCurrentTestTrace(this.#getInternals())
    await this.#emitTestArtifacts(ended, state === 'failed', flushed)
  }

  startScenario(name: string, meta: StartScenarioMeta = {}) {
    this.#startNextFile()
    this.#currentTestStartWallTime = Date.now()
    this.#sessionCapturer?.networkReplay?.startTest()
    tmStartScenario(this.#getInternals(), name, meta)
    recordTraceBoundary(this.#getInternals(), meta.file)
  }

  async endScenario(state: TestStats['state'] = 'passed', error?: string) {
    await endReplayedTest(this.#sessionCapturer, () => this.#drainPage())
    await this.#sessionCapturer?.settleRowShots()
    const ended = this.#testManager?.getCurrentTest() ?? null
    tmEndScenario(this.#getInternals(), state, error)
    await settlePageResources(this.#getInternals())
    await captureFinalFrame(this.#getInternals())
    const flushed = flushCurrentTestTrace(this.#getInternals())
    await this.#emitTestArtifacts(ended, state === 'failed', flushed)
  }

  /** Build the per-test artifact bag from live plugin state and delegate to the
   *  emitter (which copies the mutable inputs synchronously before awaiting). */
  #emitTestArtifacts(
    endedTest: TestStats | null,
    failed: boolean,
    flushed: Promise<TraceArtifact | undefined>
  ): Promise<void> {
    return this.#testArtifacts.emit({
      mode: this.#options.mode,
      granularity: this.#options.traceGranularity,
      screenshotPolicy: this.#options.screenshot,
      videoPolicy: this.#options.video,
      failed,
      flushed,
      startWallTime: this.#currentTestStartWallTime,
      sessionId: this.#sessionId,
      endedTest,
      actionSnapshots: this.#actionSnapshots,
      frames: this.#screencast?.frames,
      outcomes: this.#testManager?.lastTestOutcomes() ?? [],
      captureFormat: this.#screencastSettings.effective.captureFormat,
      testFilePath: this.#testFilePath,
      onArtifact: (a) => this.#artifacts.push(a),
      onLog: (level, msg) => log[level](msg)
    })
  }

  #flushPendingTestActions() {
    tmFlushPendingTestActions(this.#getInternals())
    ensureRunnerlessTracking(this.#getInternals(), DETECTED_RUNNER)
    // The first test's startTest fires before the driver/capturer exists, so
    // its per-test boundary is recorded here once capture is live.
    if (this.#options.traceGranularity === 'test') {
      recordTraceBoundary(this.#getInternals(), this.#testFilePath)
    }
  }

  async onDriverCreated(driver: SeleniumDriverLike) {
    this.#startNextFile()
    // Before any await: build() notes its builder and creates its driver in one synchronous turn.
    this.#interceptByDriver.set(driver, this.#pendingIntercept)
    await sessionOnDriverCreated(this.#getInternals(), driver)
  }

  onCommand(cmd: CapturedCommand): Promise<void> {
    const handled = handleOnCommand(this.#getInternals(), cmd).catch((err) =>
      log.warn(`Command capture failed: ${errorMessage(err)}`)
    )
    this.#sessionCapturer?.track(handled)
    return handled
  }

  onActionsPerformed(driver: SeleniumDriverLike): void {
    handleActionsPerformed({ ...this.#getInternals(), driver })
  }

  /** Fallback path only: under the preload the destination instrumented itself. */
  async instrumentNavigationTarget() {
    const capturer = this.#sessionCapturer
    if (
      !observesPage(this.#options.mode) ||
      !capturer ||
      capturer.preloadRegistered
    ) {
      return
    }
    await capturer.injectScript()
  }

  #openUiWindow() {
    if (this.#uiUrlOpened) {
      return
    }
    this.#uiUrlOpened = true
    openDashboard(this.#options.hostname, this.#options.port, {
      keepFocus: /safari/i.test(this.#pendingBrowserName ?? '')
    })
  }

  /** Safari delivers synthesized input only to its frontmost window and
   *  reports success either way; the dashboard, or anything else, can take the
   *  front mid-test. Switching to the session's own window handle brings that
   *  window forward, and only that one. */
  async focusForInput() {
    if (!observesPage(this.#options.mode)) {
      return
    }
    const internals = this.#getInternals()
    const driver = internals.driver as
      | (SeleniumDriverLike & {
          switchTo?: () => { window: (handle: string) => Promise<void> }
        })
      | undefined
    const caps = internals.sessionCapturer?.metadata?.capabilities as
      { browserName?: string } | undefined
    const { getWindowHandle, executeScript } = getDriverOriginals()
    if (
      !driver?.switchTo ||
      !getWindowHandle ||
      !executeScript ||
      !/safari/i.test(caps?.browserName ?? '')
    ) {
      return
    }
    // A window switch resets the context to the top level, so a test inside a
    // frame is left alone; and a focused window needs no switch at all.
    const unfocused = await executeScript(
      driver,
      'return window === window.top && !document.hasFocus()'
    )
    if (unfocused === true) {
      await driver.switchTo().window(await getWindowHandle(driver))
    }
  }

  /** The browser the next `build()` asks for, read before the dashboard opens. */
  #pendingBrowserName: string | undefined
  #pendingIntercept = false
  #interceptByDriver = new WeakMap<SeleniumDriverLike, boolean>()
  noteBuilder(builder: unknown) {
    const caps = (
      builder as { getCapabilities?: () => { get?: (k: string) => unknown } }
    ).getCapabilities?.()
    const name = caps?.get?.('browserName')
    this.#pendingBrowserName = typeof name === 'string' ? name : undefined
    this.#pendingIntercept = requestsInterceptedNetwork(caps)
  }

  // `finalizeTestRun` has run; in a worker that rejoined a dashboard the session itself is not finalized.
  #runEnded = false
  /** A runner's worker that is handed another file after ending one records it as a run of its own. */
  #startNextFile(): void {
    if (!this.#runEnded || runnerPid() === undefined) {
      return
    }
    this.#runEnded = false
    this.#finalized = false
    void this.#sessionCapturer?.closeWebSocket()
    this.#sessionCapturer?.cleanup()
    this.#sessionCapturer = undefined
    this.#testReporter = undefined
    this.#suiteManager = undefined
    this.#testManager = undefined
    this.#driver = undefined
    this.#testFilePath = undefined
    this.#actionSnapshots = []
    this.#snapshotCaptures = []
    this.#specRanges = []
    this.#flushedSpecs = new Set()
    this.#traceFlushes = []
    this.#artifacts = []
    this.#filmstripFrames = []
  }

  #finalized = false
  get finalized() {
    return this.#finalized
  }

  /** Per-driver cleanup; keeps capturer/suite/testManager/backend alive. */
  async onDriverEnd() {
    await sessionOnDriverEnd(this.#getInternals())
  }

  async onSessionEnd() {
    await sessionOnSessionEnd(this.#getInternals())
  }

  async onProcessExit() {
    return this.onSessionEnd()
  }

  #plan: RunPlanWsPayload | undefined

  /** The first driver opens the connection it goes out on. */
  startRun(plan: RunPlanWsPayload) {
    if (!this.#isReuse) {
      this.#plan = plan
      this.#sendPlan()
    }
  }

  #sendPlan() {
    if (this.#plan) {
      this.#sessionCapturer?.sendUpstream(WS_SCOPE.runPlan, this.#plan)
    }
  }

  /**
   * Cucumber / mocha / jest after-all hook. Mark the suite finished so the
   * dashboard updates pre-exit, then run the session-wide teardown
   * (`onSessionEnd`) — capturer cleanup, summary log, interactive shutdown
   * path. `onBeforeQuit` already handled the PER-driver finalize for each
   * scenario; this is the one-time finish.
   *
   * onTestRunComplete fires AFTER per-scenario `After` hooks, so any state
   * updates queued in the cucumber lifecycle have already flushed by here.
   */
  async finalizeTestRun() {
    this.#runEnded = true
    this.#testManager?.finalizeSession()
    this.#suiteManager?.finalize()
    this.#testReporter?.updateSuites()
    if (this.#plan) {
      this.#plan = {}
      this.#sendPlan()
      this.#plan = undefined
    }
    if (this.#isReuse) {
      // Reuse mode (rerun child): close the WS now so the child's event
      // loop can drain and the process exits on its own. Skip
      // onSessionEnd's interactive shutdown branch.
      await this.#sessionCapturer?.closeWebSocket()
      return
    }
    await this.onSessionEnd()
  }

  get sessionCapturer() {
    return this.#sessionCapturer
  }
  get isReuse() {
    return this.#isReuse
  }
  get rerunManager() {
    return this.#rerunManager
  }

  isWaitingForClose() {
    return this.#keepAliveTimer !== undefined
  }

  clearKeepAlive() {
    if (this.#keepAliveTimer) {
      clearInterval(this.#keepAliveTimer)
      this.#keepAliveTimer = undefined
    }
  }
}

const plugin = new SeleniumDevToolsPlugin()

const patched = patchSelenium({
  onBeforeBuild: (builder) => {
    plugin.noteBuilder(builder)
    if (observesPage(plugin.options.mode)) {
      ensureBidiCapability(builder)
    }
    if (plugin.options.headless) {
      ensureHeadlessChrome(builder)
    }
  },
  onDriverCreated: (driver) => plugin.onDriverCreated(driver),
  onCommand: (cmd) => plugin.onCommand(cmd),
  observesPage: () => observesPage(plugin.options.mode),
  afterNavigation: () => plugin.instrumentNavigationTarget(),
  beforeInput: () => plugin.focusForInput(),
  beforeTyping: (element, args) =>
    observesPage(plugin.options.mode)
      ? noteTypedIntoElement(
          element,
          args,
          plugin.sessionCapturer?.isNativeAppSession === true
        )
      : Promise.resolve(),
  afterActions: (driver) => plugin.onActionsPerformed(driver),
  orderMark: (driver) =>
    readPageOrder(plugin.sessionCapturer, driver, plugin.options.mode),
  // Per-scenario cleanup ONLY here (finalizes that driver's screencast,
  // clears per-driver state). The session-wide teardown — set-finalized,
  // session summary, capturer cleanup, interactive shutdown — lives in
  // `finalizeTestRun` (cucumber/mocha/jest `onTestRunComplete`) and the
  // beforeExit/exit handlers in processHooks. Wiring `onSessionEnd` here
  // broke multi-scenario runs: its `if (finalized) return` guard meant
  // scenario 2+ never got their per-driver finalize → missing screencast.
  onBeforeQuit: () => plugin.onDriverEnd(),
  // Block `await Builder.build()` until the dashboard is connected.
  waitForReady: () => plugin.waitForUiReady()
})

if (patched) {
  log.info('✓ selenium-devtools attached — waiting for driver creation')
}

// Patch eagerly (user specs must see the wrappers before they import assert);
// the gate runs per call because DevTools.configure() may change the mode later.
patchNodeAssert(
  (cmd) => {
    if (plugin.options.captureAssertions) {
      void plugin.onCommand(cmd)
    }
  },
  () => observesPage(plugin.options.mode)
)

// Never rewrites the libraries' own errors, so off means unwrapped, unlike node:assert's gate.
const assertionLibraries = captureAssertionLibraries({
  record: (cmd) => void plugin.onCommand(toCapturedCommand(cmd)),
  isActive: () =>
    observesPage(plugin.options.mode) && plugin.options.captureAssertions
})

const runnerHookCallbacks: RunnerHookCallbacks = {
  onTestStart: (
    name,
    file,
    callSource,
    suiteName,
    suiteCallSource,
    attempt,
    fullTitle
  ) => {
    assertionLibraries.forSpecFile(file)
    return plugin.startTest(
      name,
      buildStartTestMeta(
        file,
        callSource,
        suiteName,
        suiteCallSource,
        attempt,
        fullTitle
      )
    )
  },
  // Return the promise so the runner hook awaits the full attach chain.
  onTestEnd: (state, error) =>
    plugin.endTest(state === 'pending' ? 'skipped' : state, error),
  onScenarioStart: (name, file, callSource, featureName, featureCallSource) => {
    assertionLibraries.forSpecFile(file)
    plugin.startScenario(name, {
      file,
      callSource,
      featureName,
      featureCallSource
    })
  },
  onScenarioEnd: (state, error) =>
    plugin.endScenario(state === 'pending' ? 'skipped' : state, error),
  onRunStart: (plan) => plugin.startRun(plan),
  onTestRunComplete: () => plugin.finalizeTestRun()
}

/** Read by mocha when this package is loaded with `--require`; see `claimMochaRootHooks`. */
export const mochaHooks = (): MochaRootHooks =>
  claimMochaRootHooks(runnerHookCallbacks)

// Runner globals are published after `--require`, so retry briefly; mocha takes `mochaHooks` instead.
const registerHooks = () => tryRegisterRunnerHooks(runnerHookCallbacks)
if (!registerHooks()) {
  let attempts = 0
  const interval = setInterval(() => {
    attempts++
    if (registerHooks() || attempts >= 20) {
      clearInterval(interval)
    }
  }, 100)
}

registerProcessHooks(plugin)

export const DevTools = {
  configure: (opts: DevToolsOptions) => plugin.configure(opts),
  startTest: (name: string, meta?: { file?: string }) =>
    plugin.startTest(name, meta),
  endTest: (state: TestStats['state'] = 'passed') => plugin.endTest(state)
}

export default DevTools
export { TEST_STATE, NAVIGATION_COMMANDS }
export type { DevToolsOptions, TestStats }
