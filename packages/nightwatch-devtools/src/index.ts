/**
 * Nightwatch DevTools Plugin
 *
 * Integrates Nightwatch with WebdriverIO DevTools following the WDIO service pattern.
 * Captures commands, network requests, and console logs during test execution in real-time.
 */

import { fileURLToPath } from 'node:url'
import {
  announceTraces,
  errorMessage,
  finalizeTraceExport,
  flushRangeLogged,
  resolveAdapterOutputDir,
  TestAttemptTracker,
  configureInputMasking,
  configureOrderRecording,
  endReplayedTest,
  stopNetworkReplay,
  configureSecretRedaction,
  startPayloadSpill,
  type PayloadSpill,
  type SpecRange,
  type TraceArtifact,
  type TraceExportContext
} from '@wdio/devtools-core'
import { buildTraceContext } from './trace-context.js'
import { emitTestArtifacts } from './test-artifacts.js'
import { wireAssertCapture } from './helpers/assertCapture.js'
import { stop as stopBackend } from '@wdio/devtools-backend'
import {
  DEFAULT_TRACE_RESOURCES,
  REUSE_ENV,
  assertDevToolsMode,
  capturesTrace,
  ignoredOptionsWarning,
  startsBackend,
  type CucumberPickle,
  type CucumberPickleStep,
  observesPage
} from '@wdio/devtools-shared'
import logger from '@wdio/logger'
import { PLUGIN_GLOBAL_KEY, PLUGIN_GLOBALS_KEY } from './constants.js'
import {
  handleReuseMode,
  openDashboardWindow,
  finalizeAllSuites,
  logRunSummary,
  waitForDashboardClose,
  runPluginBefore,
  type DashboardWindow,
  type PluginBeforeCtx
} from './run-lifecycle.js'
import type { PluginInternals } from './plugin-internals.js'
import type { SessionCapturer } from './session.js'
import type { TestReporter } from './reporter.js'
import {
  PluginScreencast,
  resolveScreencastOptions
} from './plugin-screencast.js'
import type { TestManager } from './helpers/testManager.js'
import type { SuiteManager } from './helpers/suiteManager.js'
import type { BrowserProxy } from './helpers/browserProxy.js'
import type {
  DevToolsOptions,
  NightwatchBrowser,
  NightwatchCurrentTest,
  NightwatchEventHub,
  SuiteStats,
  TestStats
} from './types.js'
import { registerEventHandlers as registerEventHandlersImpl } from './event-hub.js'
import {
  cucumberBefore as cucumberLifecycleBefore,
  cucumberAfter as cucumberLifecycleAfter,
  captureCucumberScenarioBeforeQuit as cucumberLifecycleBeforeQuit,
  cucumberBeforeStep as cucumberLifecycleBeforeStep,
  cucumberAfterStep as cucumberLifecycleAfterStep,
  type CucumberResult
} from './cucumber-lifecycle.js'
import {
  adoptTest,
  resolveSuiteMetadata,
  pickCurrentTestName,
  startNextTest,
  closePreviousRunningTest,
  wrapBrowserOnce,
  closeOutTestcases
} from './test-lifecycle.js'
import { ensureSessionInitialized } from './session-init.js'
import { captureNativeAssertions } from './helpers/nativeAssertions.js'
import { flushTestSlice, recordSpecSliceBoundary } from './trace-slices.js'
import {
  getTestIcon,
  incrementCounters,
  buildPluginMetadataOptions,
  nightwatchRunnerId
} from './helpers/utils.js'

const log = logger('@wdio/nightwatch-devtools')

class NightwatchDevToolsPlugin {
  private options: Required<DevToolsOptions>
  private sessionCapturer!: SessionCapturer
  private testReporter!: TestReporter
  private testManager!: TestManager
  private suiteManager!: SuiteManager
  private browserProxy!: BrowserProxy
  private isScriptInjected = false
  #currentTest: unknown = null
  #currentScenarioSuite: SuiteStats | null = null
  #currentStep: unknown = null
  #lastSessionId: string | null = null
  #dashboard?: DashboardWindow
  #isCucumberRunner = false
  #passCount = 0
  #failCount = 0
  #skipCount = 0
  #configPath: string | undefined
  #srcFolders: string[] = []

  /** Index ranges into the session capturer's flat arrays, one per spec file. */
  #specRanges: SpecRange[] = []

  /** Set of spec files already flushed to disk. */
  #flushedSpecs = new Set<string>()

  /** Every trace/video artifact seen this run (retained or not), for the
   *  end-of-run artifacts manifest. Populated via the context's onArtifact. */
  #artifacts: TraceArtifact[] = []

  /** In-flight fire-and-forget eager/boundary slice flushes, awaited at finalize
   *  so the last slice's write + its manifest entry land before teardown. */
  #traceFlushes: Promise<unknown>[] = []
  /** Keeps a session trace's screenshots, frames and bodies on disk instead of in memory. */
  #payloadSpill?: PayloadSpill

  #getRerunLabel() {
    return process.env[REUSE_ENV.RERUN_ENTRY_TYPE] === 'test'
      ? process.env[REUSE_ENV.RERUN_LABEL]?.trim()
      : undefined
  }

  #screencast: PluginScreencast
  #bidiEnabled = false
  #armedSessionId: string | undefined

  /** Wall-clock ms at the current test/scenario start — the lower bound of that
   *  test's action-snapshot and video-frame window (per-test artifact slicing). */
  #currentTestStartWallTime = 0

  // Nightwatch `--retries` and cross-worker reruns may reset this in-process
  // tracker; only retries that re-enter this process's start hook are counted.
  #attemptTracker = new TestAttemptTracker()

  constructor(options: DevToolsOptions = {}) {
    assertDevToolsMode(options.mode)
    const mode = options.mode ?? 'live'
    // Resolve the defaults ONCE and gate on the resolved values: reading the raw
    // `options.filmstrip === true` left the default-on filmstrip inert unless a
    // config set it explicitly, so the recorder never started while
    // `this.options.filmstrip` claimed it was on.
    const filmstrip = options.filmstrip ?? true
    const video = options.video ?? 'off'
    const screencast = resolveScreencastOptions({
      mode,
      filmstrip,
      video,
      screencast: options.screencast
    })
    this.options = {
      port: options.port ?? 3000,
      hostname: options.hostname ?? 'localhost',
      screencast: screencast.options,
      bidi: options.bidi ?? false,
      captureAssertions: options.captureAssertions ?? true,
      recordOrder: options.recordOrder ?? false,
      mcp: options.mcp ?? false,
      mode,
      traceFormat: options.traceFormat ?? 'zip',
      traceGranularity: options.traceGranularity ?? 'session',
      tracePolicy: options.tracePolicy ?? 'on',
      filmstrip,
      traceResources: options.traceResources ?? DEFAULT_TRACE_RESOURCES,
      screenshot: options.screenshot ?? 'off',
      video,
      // No live Allure signal in Nightwatch (produce-only), so no auto-detect:
      // off by default, opt-in via the option.
      emitArtifactsManifest: options.emitArtifactsManifest ?? false,
      maskInputs: options.maskInputs ?? true,
      maskSelectors: options.maskSelectors ?? [],
      secrets: options.secrets ?? []
    }
    configureInputMasking(this.options)
    configureOrderRecording(this.options.recordOrder)
    for (const warning of configureSecretRedaction(
      this.options,
      process.env,
      (message) => log.warn(message)
    )) {
      log.warn(warning)
    }
    const policyWarning = ignoredOptionsWarning(options, mode)
    if (policyWarning) {
      log.warn(policyWarning)
    }
    this.#screencast = new PluginScreencast(
      screencast.options,
      filmstrip || video !== 'off'
    )
    this.#bidiEnabled = options.bidi === true
  }

  // Single internals "bag" — structurally satisfies all 4 lifecycle ctx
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
        return self.options
      },
      get hostname() {
        return self.options.hostname
      },
      get port() {
        return self.options.port
      },
      get mode() {
        return self.options.mode
      },
      get traceResources() {
        return self.options.traceResources
      },
      get screencastOptions() {
        return self.#screencast.options
      },
      get bidiEnabled() {
        return self.#bidiEnabled
      },
      get captureAssertions() {
        return self.options.captureAssertions
      },
      get sessionCapturer() {
        return self.sessionCapturer
      },
      set sessionCapturer(v) {
        self.sessionCapturer = v
      },
      get testReporter() {
        return self.testReporter
      },
      set testReporter(v) {
        self.testReporter = v
      },
      get testManager() {
        return self.testManager
      },
      set testManager(v) {
        self.testManager = v
      },
      get suiteManager() {
        return self.suiteManager
      },
      set suiteManager(v) {
        self.suiteManager = v
      },
      get browserProxy() {
        return self.browserProxy
      },
      set browserProxy(v) {
        self.browserProxy = v
      },
      get isScriptInjected() {
        return self.isScriptInjected
      },
      set isScriptInjected(v) {
        self.isScriptInjected = v
      },
      get dashboard() {
        return self.#dashboard
      },
      set dashboard(v) {
        self.#dashboard = v
      },
      get passCount() {
        return self.#passCount
      },
      set passCount(v) {
        self.#passCount = v
      },
      get failCount() {
        return self.#failCount
      },
      set failCount(v) {
        self.#failCount = v
      },
      get skipCount() {
        return self.#skipCount
      },
      set skipCount(v) {
        self.#skipCount = v
      },
      get lastSessionId() {
        return self.#lastSessionId
      },
      set lastSessionId(v) {
        self.#lastSessionId = v
      },
      get armedSessionId() {
        return self.#armedSessionId
      },
      set armedSessionId(v) {
        self.#armedSessionId = v
      },
      get srcFolders() {
        return self.#srcFolders
      },
      set srcFolders(v) {
        self.#srcFolders = v
      },
      get screencastRecorder() {
        return self.#screencast.recorder
      },
      set screencastRecorder(v) {
        self.#screencast.recorder = v
      },
      get screencastSessionId() {
        return self.#screencast.sessionId
      },
      set screencastSessionId(v) {
        self.#screencast.sessionId = v
      },
      get screencastRotation() {
        return self.#screencast.rotation
      },
      set screencastRotation(v) {
        self.#screencast.rotation = v
      },
      get configPath() {
        return self.#configPath
      },
      get runner() {
        return nightwatchRunnerId(self.#isCucumberRunner)
      },
      getCurrentTest: () => self.#currentTest,
      getCurrentScenarioSuite: () => self.#currentScenarioSuite,
      getCurrentStep: () => self.#currentStep,
      setCurrentTest: (t) => {
        self.#currentTest = t
      },
      setCurrentScenarioSuite: (s) => {
        self.#currentScenarioSuite = s
      },
      setCurrentStep: (s) => {
        self.#currentStep = s
      },
      clearExecutionData: () => {
        self.testReporter.clearExecutionData()
        self.suiteManager.clearExecutionData()
        self.#attemptTracker.reset()
      },
      adoptTest: (suite, title) =>
        adoptTest(self.#getInternals(), suite, title),
      recordAttempt: (uid, specFile) =>
        self.#attemptTracker.recordStart(uid, specFile),
      recordOutcome: (uid, state) =>
        self.#attemptTracker.recordOutcome(uid, state),
      attemptFor: (uid) => self.#attemptTracker.attemptFor(uid),
      buildMetadataOptions: () => self.#buildMetadataOptions(),
      ensureSessionInitialized: (b) => self.#ensureSessionInitialized(b),
      finalizeCurrentScreencast: () => self.#finalizeCurrentScreencast(),
      wrapBrowserOnce: (b) => self.#wrapBrowserOnce(b),
      incrementCount: (s) => self.#incrementCount(s),
      testIcon: (s) => self.#testIcon(s),
      setCucumberRunner: (v) => {
        self.#isCucumberRunner = v
      },
      getRerunLabel: () => self.#getRerunLabel(),
      get traceMode() {
        return capturesTrace(self.options.mode)
      },
      get traceGranularity() {
        return self.options.traceGranularity
      },
      get specRanges() {
        return self.#specRanges
      },
      get flushedSpecs() {
        return self.#flushedSpecs
      },
      flushTraceRange: (range) => self.#flushSpecTrace(range),
      emitTestArtifacts: (uid, failed) => self.#emitTestArtifacts(uid, failed)
    }
    return this.#internals
  }

  /** Boundary cast: currentTest is Nightwatch's loose bag; only uid is read. */
  #currentTestUid(): string | undefined {
    return (this.#currentTest as { uid?: string } | null)?.uid
  }

  #handleReuseMode(): void {
    handleReuseMode(this.#getInternals())
  }

  async before() {
    const internals = this.#getInternals() as unknown as PluginBeforeCtx
    internals.setConfigPath = (v) => {
      this.#configPath = v
    }
    internals.openDashboardAt = (url, closed) =>
      openDashboardWindow(this.#getInternals(), url, closed)
    internals.handleReuse = () => this.#handleReuseMode()
    internals.plugin = this
    await runPluginBefore(internals)
    if (this.options.captureAssertions && observesPage(this.options.mode)) {
      // Patched once per process, which a worker thread reuses for its next file: read off the plugin running then.
      const running = () =>
        (globalThis as Record<string, unknown>)[
          PLUGIN_GLOBAL_KEY
        ] as NightwatchDevToolsPlugin
      wireAssertCapture(
        () => running().sessionCapturer,
        // Rows are tagged per-`it` (BrowserProxy.assertionTestUid); `#currentTestUid`
        // — the lifecycle test, which the BDD interface pins to the module's
        // first `it` — is only the fallback, and stays the artifact/slice key.
        () =>
          running().browserProxy?.assertionTestUid() ??
          running().#currentTestUid(),
        () => running().browserProxy?.scopeReadValuesToRowTest()
      )
    }
  }

  async #ensureSessionInitialized(browser: NightwatchBrowser) {
    await ensureSessionInitialized(this.#getInternals(), browser)
    this.#payloadSpill ??= startPayloadSpill({
      mode: this.options.mode,
      granularity: this.options.traceGranularity,
      // The spill reads only the context's capture lists, never its session id.
      context: () =>
        this.sessionCapturer ? this.#traceContext('') : undefined,
      log: (level, message) => log[level](message)
    })
  }

  async #finalizeCurrentScreencast(): Promise<void> {
    await this.#screencast.finalize(this.#getInternals())
  }

  async cucumberBefore(browser: NightwatchBrowser, pickle: CucumberPickle) {
    this.#currentTestStartWallTime = Date.now()
    await cucumberLifecycleBefore(this.#getInternals(), browser, pickle)
    this.sessionCapturer?.networkReplay?.startTest()
  }

  async cucumberBeforeQuit(browser: NightwatchBrowser, result: CucumberResult) {
    await cucumberLifecycleBeforeQuit(this.#getInternals(), browser, result)
  }

  async cucumberAfter(
    browser: NightwatchBrowser,
    result: CucumberResult,
    pickle: CucumberPickle
  ) {
    await cucumberLifecycleAfter(this.#getInternals(), browser, result, pickle)
  }

  async cucumberBeforeStep(
    browser: NightwatchBrowser,
    pickleStep: CucumberPickleStep,
    pickle: CucumberPickle
  ) {
    await cucumberLifecycleBeforeStep(
      this.#getInternals(),
      browser,
      pickleStep,
      pickle
    )
  }

  async cucumberAfterStep(
    browser: NightwatchBrowser,
    result: CucumberResult,
    pickleStep: CucumberPickleStep,
    pickle: CucumberPickle
  ) {
    await cucumberLifecycleAfterStep(
      this.#getInternals(),
      browser,
      result,
      pickleStep,
      pickle
    )
  }

  #resolveSuiteMetadata(currentTest: NightwatchCurrentTest) {
    return resolveSuiteMetadata(this.#getInternals(), currentTest)
  }

  #startNextTest(
    currentSuite: SuiteStats,
    currentTestName: string,
    processedTests: Set<string>,
    specFile: string | null
  ): void {
    startNextTest(
      this.#getInternals(),
      currentSuite,
      currentTestName,
      processedTests,
      specFile
    )
  }

  #closePreviousRunningTest(
    currentSuite: SuiteStats,
    testFile: string,
    currentTest: NightwatchCurrentTest
  ): void {
    closePreviousRunningTest(
      this.#getInternals(),
      currentSuite,
      testFile,
      currentTest
    )
  }

  #wrapBrowserOnce(browser: NightwatchBrowser): void {
    wrapBrowserOnce(this.#getInternals(), browser)
  }

  async beforeEach(browser: NightwatchBrowser) {
    if (this.#isCucumberRunner) {
      return
    }
    this.#currentTestStartWallTime = Date.now()
    await this.#ensureSessionInitialized(browser)
    this.sessionCapturer?.networkReplay?.startTest()

    const currentTest = browser.currentTest as NightwatchCurrentTest | undefined
    if (!currentTest) {
      return
    }

    const {
      testFile,
      fullPath,
      suiteTitle,
      testNames,
      firstTestUnnamed,
      suiteLine,
      testLines
    } = this.#resolveSuiteMetadata(currentTest)
    const currentSuite = this.suiteManager.getOrCreateSuite(
      testFile,
      suiteTitle,
      fullPath,
      testNames,
      suiteLine,
      testLines
    )
    if (fullPath && fullPath.includes('/') && observesPage(this.options.mode)) {
      this.sessionCapturer.captureSource(fullPath).catch(() => {})
    }

    if (fullPath) {
      recordSpecSliceBoundary(this.#getInternals(), fullPath)
    }

    this.#closePreviousRunningTest(currentSuite, testFile, currentTest)

    const processedTests = this.testManager.getProcessedTests(testFile)
    const currentTestName = pickCurrentTestName(
      currentTest,
      testNames,
      processedTests,
      firstTestUnnamed
    )
    // Left empty, the first command names it; this still held the last spec's test.
    this.#currentTest = null
    if (currentTestName) {
      this.#startNextTest(
        currentSuite,
        currentTestName,
        processedTests,
        fullPath
      )
    }
    this.#wrapBrowserOnce(browser)
  }

  async afterEach(browser: NightwatchBrowser) {
    await endReplayedTest(this.sessionCapturer, async () => {
      if (browser) {
        await this.sessionCapturer?.captureTrace(browser)
      }
    })
    await this.sessionCapturer?.rowShots?.settled()
    // Cucumber runner manages its own lifecycle via cucumberHooks.cjs
    if (this.#isCucumberRunner) {
      return
    }

    if (browser && this.sessionCapturer) {
      try {
        this.browserProxy.closeUnrunWaits()
        this.#closeOutTestcases(browser)
        if (this.options.captureAssertions) {
          await captureNativeAssertions(
            this.sessionCapturer,
            browser,
            browser.currentTest as NightwatchCurrentTest | undefined,
            this.#currentTestUid(),
            this.browserProxy.drainNativeAssertCalls()
          )
        }
        await this.sessionCapturer.captureTraceAtTestEnd(browser)
        await this.sessionCapturer.captureFinalFrame()
        // Flush this test's slice before the next test overwrites its outcome.
        flushTestSlice(this.#getInternals())
        const results = (browser.currentTest as NightwatchCurrentTest)?.results
        const failed =
          !!results && ((results.errors ?? 0) > 0 || (results.failed ?? 0) > 0)
        await this.#emitTestArtifacts(this.#currentTestUid(), failed)
      } catch (err) {
        log.error(`Failed to capture trace: ${errorMessage(err)}`)
      }
    }
  }

  #closeOutTestcases(browser: NightwatchBrowser): void {
    closeOutTestcases(this.#getInternals(), browser)
  }

  /** Directory for produced artifacts — next to the test file, else the config,
   *  else cwd (mirrors #traceContext's resolution). */
  get #outputDir(): string {
    return resolveAdapterOutputDir({
      testFilePath: this.browserProxy?.getCurrentTestFullPath?.() ?? undefined,
      configPath: this.#configPath
    })
  }

  /** Produce (never attach — no live Allure API) this test's per-test screenshot
   *  and video slice. No-op outside trace mode + `test` granularity (core-gated).
   *  Shared by the per-test `afterEach` and the cucumber per-scenario finalize. */
  async #emitTestArtifacts(
    uid: string | undefined,
    failed: boolean
  ): Promise<void> {
    const attempt = uid ? this.#attemptTracker.attemptFor(uid) : undefined
    await emitTestArtifacts({
      mode: this.options.mode,
      granularity: this.options.traceGranularity,
      screenshotPolicy: this.options.screenshot,
      videoPolicy: this.options.video,
      failed,
      actionSnapshots: this.sessionCapturer.actionSnapshots,
      frames: this.#screencast.frames,
      startWallTime: this.#currentTestStartWallTime,
      outcomes: uid ? this.#attemptTracker.forTest(uid, attempt) : [],
      uid,
      attempt,
      sessionId: this.sessionCapturer?.metadata?.sessionId,
      outputDir: this.#outputDir,
      captureFormat: this.#screencast.options.captureFormat,
      onArtifact: (a) => this.#artifacts.push(a),
      onLog: (level, msg) => log[level](msg)
    })
  }

  async after(browser?: NightwatchBrowser) {
    // The session is over, so a late drain must not reach it.
    this.sessionCapturer?.nativeNetwork.stop()
    // A replayed run's intercepts and ordered-replay preload end with it; the ordered replay logs what it released.
    await stopNetworkReplay((level, message) => log[level](message))
    this.browserProxy?.closeUnrunWaits()
    // Drain first: a rotation still in flight would otherwise start its new
    // recorder after this finalize and strand the poll interval.
    await this.#screencast.rotation
    await this.#finalizeCurrentScreencast()
    try {
      this.#finalizeAllSuites(browser)
      this.#logRunSummary()
      if (!startsBackend(this.options.mode)) {
        await this.#writeTraceIfNeeded()
        await this.sessionCapturer?.closeWebSocket()
        await stopBackend()
        announceTraces(this.#artifacts)
        return
      }
      if (!this.#dashboard) {
        // Reuse mode: force one final suites broadcast so the UI reflects the
        // actual outcome before the process exits.
        this.testReporter?.updateSuites()
        log.info('Run complete — flushing WebSocket...')
        await this.sessionCapturer?.closeWebSocket()
        return
      }
      // Only the dashboard may keep the backend busy from here on.
      await this.sessionCapturer?.closeWebSocket()
      this.sessionCapturer?.cleanup()
      await waitForDashboardClose(this.#getInternals())
    } catch (err) {
      log.error(`Failed to stop backend: ${errorMessage(err)}`)
    }
  }

  #finalizeAllSuites(browser?: NightwatchBrowser): void {
    finalizeAllSuites(this.#getInternals(), browser)
  }

  #logRunSummary(): void {
    logRunSummary(this.#getInternals())
  }

  /** Thin wrapper so boundary flushes and the final flush share one path.
   *  flushRangeLogged logs+swallows a failed flush (shared spec/test string) so
   *  the fire-and-forget boundary callers don't each re-implement the guard. */
  #flushSpecTrace(range: SpecRange): Promise<TraceArtifact | undefined> {
    const sessionId = this.sessionCapturer.metadata?.sessionId
    if (!sessionId) {
      return Promise.resolve(undefined)
    }
    // Track the promise (before it's added to awaitPending) so finalize awaits
    // this fire-and-forget flush — its context snapshot already excludes it.
    const flush = flushRangeLogged(this.#traceContext(sessionId), range)
    this.#traceFlushes.push(flush)
    return flush
  }

  /** Assemble the framework-agnostic trace-export context from plugin state.
   *  Output dir ignores the spec range — nightwatch writes next to config. */
  #traceContext(sessionId: string): TraceExportContext {
    return buildTraceContext(
      {
        mode: this.options.mode,
        policy: this.options.tracePolicy,
        granularity: this.options.traceGranularity,
        format: this.options.traceFormat,
        capturer: this.sessionCapturer,
        suites: this.suiteManager.getAllSuites().values(),
        outcomes: this.#attemptTracker,
        ranges: this.#specRanges,
        flushed: this.#flushedSpecs,
        artifacts: this.#artifacts,
        traceFlushes: this.#traceFlushes,
        emitArtifactsManifest: this.options.emitArtifactsManifest,
        screencastFrames: this.options.filmstrip
          ? this.#screencast.frames
          : undefined,
        accumulatedFrames: this.#screencast.accumulated,
        configPath: this.#configPath,
        testFilePath:
          this.browserProxy?.getCurrentTestFullPath?.() ?? undefined,
        log: (level, msg) => log[level](msg)
      },
      sessionId
    )
  }

  async #writeTraceIfNeeded(): Promise<void> {
    const sessionId = this.sessionCapturer?.metadata?.sessionId
    if (!this.sessionCapturer || !sessionId) {
      return
    }
    await finalizeTraceExport(this.#traceContext(sessionId))
  }

  #buildMetadataOptions() {
    return buildPluginMetadataOptions({
      isCucumberRunner: this.#isCucumberRunner,
      configPath: this.#configPath
    })
  }

  #incrementCount(state: TestStats['state']): void {
    const counters = {
      passCount: this.#passCount,
      failCount: this.#failCount,
      skipCount: this.#skipCount
    }
    incrementCounters(counters, state)
    this.#passCount = counters.passCount
    this.#failCount = counters.failCount
    this.#skipCount = counters.skipCount
  }

  #testIcon(state: TestStats['state']): string {
    return getTestIcon(state)
  }

  /** The hub keeps its listeners for as long as the process runs, so they serve the plugin that is `current`. */
  registerEventHandlers(
    eventHub: NightwatchEventHub,
    current: () => NightwatchDevToolsPlugin = () => this
  ): void {
    registerEventHandlersImpl(eventHub, {
      getSessionCapturer: () => current().sessionCapturer,
      buildMetadataOptions: () => current().#buildMetadataOptions(),
      setCucumberRunner: (v: boolean) => {
        current().#isCucumberRunner = v
      }
    })
  }

  /** The capture of a worker thread's next file; this one no longer listens to the console and the output. */
  forNextFile(options?: DevToolsOptions): NightwatchDevToolsPlugin {
    this.sessionCapturer?.cleanup()
    const next = new NightwatchDevToolsPlugin(options)
    next.#isCucumberRunner = this.#isCucumberRunner
    return next
  }
}

export const cucumberHooksPath = fileURLToPath(
  new URL('./helpers/cucumberHooks.cjs', import.meta.url)
)

export default function createNightwatchDevTools(options?: DevToolsOptions) {
  let plugin = new NightwatchDevToolsPlugin(options)
  let workerFiles = 0

  const globals = {
    // Set long timeout to allow user to review DevTools UI
    // The after() hook waits for the browser window to be closed
    asyncHookTimeout: 3600000,

    before: async function (this: unknown) {
      await plugin.before()
    },
    beforeEach: async function (this: unknown, browser: NightwatchBrowser) {
      await plugin.beforeEach(browser)
    },
    afterEach: async function (this: unknown, browser: NightwatchBrowser) {
      await plugin.afterEach(browser)
    },
    after: async function (this: unknown) {
      await plugin.after()
    },
    // A `test_workers` process runs these two in place of `before` and `after`.
    beforeChildProcess: async function (this: unknown) {
      // A worker thread runs file after file, and the last one's capture has ended with it.
      if (workerFiles++) {
        plugin = plugin.forNextFile(options)
      }
      await plugin.before()
    },
    afterChildProcess: async function (this: unknown) {
      await plugin.after()
    },

    registerEventHandlers: function (hub: NightwatchEventHub) {
      plugin.registerEventHandlers(hub, () => plugin)
    }
  }
  ;(globalThis as Record<string, unknown>)[PLUGIN_GLOBALS_KEY] = globals
  return globals
}

export { NightwatchDevToolsPlugin }
