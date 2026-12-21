import logger from '@wdio/logger'
import {
  beginDriverCommand,
  errorMessage,
  finalizeTraceExport,
  instanceFileSlug,
  resolveAdapterOutputDir,
  type CapturedAssert,
  type TestAttemptTracker,
  type TraceArtifact,
  type TraceExportContext
} from '@wdio/devtools-core'
import {
  observesPage,
  startsBackend,
  type TestMetadataMap
} from '@wdio/devtools-shared'
import type { Capabilities } from '@wdio/types'
import type { WebDriverCommands } from '@wdio/protocols'

import { SessionCapturer } from './session.js'
import { TypedInputReads } from './typed-input.js'
import type { ExpectAssertion } from './assert-capture.js'
import { AssertionTracker, matcherCallKey } from './assertion-tracker.js'
import { TraceSliceTracker } from './trace-slices.js'
import { isServiceProbe } from './action-snapshot.js'
import { chrome150InputRegressionWarning, getBrowserObject } from './utils.js'
import { ScreencastLifecycle } from './screencast-lifecycle.js'
import {
  restartBidiCapture,
  subscribeResponseStarted
} from './bidi-listeners.js'
import type { ServiceOptions, TraceType } from './types.js'
import {
  CONTEXT_CHANGE_COMMANDS,
  HOOKS_SETTLE_TIMEOUT_MS,
  LOCATOR_COMMANDS,
  PAGE_TRANSITION_COMMANDS
} from './constants.js'
import { isAppiumSession } from './mobile.js'
import { stampRunnerMetadata } from './wdio-runner-id.js'
import { publishConfigFile } from './standalone.js'
import { InterceptedNetwork } from './intercepted-network.js'
import {
  CommandStack,
  HooksInFlight,
  isServiceWork,
  runAsServiceWork,
  waitConditionId
} from './command-stack.js'
import { OrderedReplayHooks, prepareReplaySession } from './ordered-replay.js'
import {
  armReplay,
  attachBidi,
  captureSessionMetadata,
  createSessionCapturer,
  injectScriptSync,
  registerGetSnapshot,
  restoreDashboardFocus
} from './session-start.js'
import { ActionFrames } from './action-frames.js'
import { enterCommand, placeInOrder, type CommandRows } from './command-rows.js'
import { emitTestArtifacts } from './test-artifacts.js'
import type { SessionIdentity } from './multiremote.js'

const log = logger('@wdio/devtools-service')

type CommandHook = (...args: never[]) => unknown

/** What a recorder reads from the worker-level service: test identity, the run's ledgers and its options. */
export interface RecorderContext {
  options: ServiceOptions
  testMetadata: TestMetadataMap
  attemptTracker: TestAttemptTracker
  artifacts: TraceArtifact[]
  getCaptureType: () => TraceType
  getTestUid: () => string | undefined
  getStepUid: () => string | undefined
  getTestStartWallTime: () => number
  emitsManifest: () => boolean
}

/** Everything recorded for one browser session: its capturer, command hooks, snapshots, screencast and trace export. */
export class SessionRecorder {
  readonly #ctx: RecorderContext
  readonly #options: ServiceOptions
  #sessionCapturer: SessionCapturer
  #browser?: WebdriverIO.Browser
  #instanceName?: string
  #frames: ActionFrames
  #nativeNetwork?: InterceptedNetwork
  #assertionTracker: AssertionTracker
  /** The matcher calls a spec command ran on this session in since their outermost matcher began. */
  #callsThatRanCommand = new WeakSet<object>()
  /** This session's trace and video artifacts, for its own manifest; each is also added to the run-wide list. */
  #artifacts: TraceArtifact[] = []
  #recordArtifact = (artifact: TraceArtifact) => {
    this.#artifacts.push(artifact)
    this.#ctx.artifacts.push(artifact)
  }
  #screencast: ScreencastLifecycle
  #slices: TraceSliceTracker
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
  // This is used to track if the injection script is currently being injected
  #injecting = false
  /** In-flight session-metadata resolution. It runs on the driver, so it lands
   *  after `start()` returns; finalize has to wait for it or a spec that fails
   *  immediately exports the fallback viewport and no device. Never rejects, so
   *  holding it unhandled until finalize attaches cannot crash the run. */
  #metadataCapture?: Promise<void>

  constructor(ctx: RecorderContext) {
    this.#ctx = ctx
    this.#options = ctx.options
    // open() replaces it; patching here would leave a console patch no one restores.
    this.#sessionCapturer = new SessionCapturer({ captureOutput: false })
    this.#frames = new ActionFrames({
      options: this.#options,
      getBrowser: () => this.#browser,
      getCapturer: () => this.#sessionCapturer,
      getTestStartWallTime: ctx.getTestStartWallTime,
      matcherPolling: () => this.#assertionTracker.matcherPolling
    })
    this.#assertionTracker = new AssertionTracker({
      getCapturer: () => this.#sessionCapturer,
      getBrowser: () => this.#browser,
      getTestUid: ctx.getTestUid,
      getStepUid: ctx.getStepUid,
      waitConditionId,
      sessionReplaced: () => this.#frames.sessionReplaced(),
      options: this.#options,
      actionSnapshots: this.#frames.snapshots
    })
    this.#screencast = new ScreencastLifecycle({
      options: this.#options,
      getBrowser: () => this.#browser,
      getCapturer: () => this.#sessionCapturer,
      getOutputDir: () => this.#outputDir,
      getTestUid: ctx.getTestUid,
      getTestStartWallTime: ctx.getTestStartWallTime,
      onArtifact: this.#recordArtifact,
      log: (level, message) => log[level](message)
    })
    this.#slices = new TraceSliceTracker({
      options: this.#options,
      getBrowser: () => this.#browser,
      getCapturer: () => this.#sessionCapturer,
      getAttemptBase: () => ctx.attemptTracker.base,
      buildExportContext: (browser) => this.#traceContext(browser)
    })
  }

  get capturer(): SessionCapturer {
    return this.#sessionCapturer
  }

  get browser(): WebdriverIO.Browser | undefined {
    return this.#browser
  }

  /** Assemble the framework-agnostic trace-export context from this recorder's
   *  state. Output dir ignores the spec range — WDIO writes next to config. */
  #traceContext(browser: WebdriverIO.Browser): TraceExportContext {
    return {
      mode: this.#options.mode,
      policy: this.#options.tracePolicy,
      granularity: this.#options.traceGranularity,
      format: this.#options.traceFormat,
      capturer: this.#sessionCapturer,
      actionSnapshots: this.#frames.snapshots,
      screencastFrames: this.#screencast.filmstripFramesForExport(),
      accumulatedFrames: this.#screencast.accumulatedFrames,
      sessionId: browser.sessionId,
      fileStem: this.#instanceName
        ? `trace-${instanceFileSlug(this.#instanceName)}-${browser.sessionId}`
        : undefined,
      instanceName: this.#instanceName,
      capabilities: browser.capabilities,
      testMetadata: this.#ctx.testMetadata,
      attemptInfoAvailable: true,
      outcomes: this.#ctx.attemptTracker,
      ranges: this.#slices.ranges,
      flushed: this.#slices.flushed,
      resolveOutputDir: () => this.#outputDir,
      log: (level, msg) => log[level](msg),
      emitManifest: this.#ctx.emitsManifest(),
      collectedArtifacts: this.#artifacts,
      onArtifact: this.#recordArtifact,
      // Settled under core's timeout cap before anything is written — every
      // slice as well as the final export, since a slice written before the
      // viewport read lands carries the fallback and cannot be corrected after
      // the fact. A `getWindowSize` left hanging by a tearing-down session
      // degrades to that fallback instead of deadlocking the export.
      metadataCapture: this.#metadataCapture
    }
  }

  /** The synchronous half of session start: binds the browser and replaces the placeholder capturer. */
  open(
    browser: WebdriverIO.Browser,
    caps: Capabilities.RequestedStandaloneCapabilities,
    { instanceName, upstream }: SessionIdentity = {}
  ) {
    this.#browser = browser
    this.#instanceName = instanceName

    const versionWarning = chrome150InputRegressionWarning(browser.capabilities)
    if (versionWarning) {
      log.warn(versionWarning)
    }

    // Only multiremote tags frames, so a single-browser run's frames stay as they were and a reload keeps one bucket.
    this.#sessionCapturer = createSessionCapturer(caps, this.#options, {
      sessionId: instanceName ? browser.sessionId : undefined,
      upstream
    })
    this.#frames.forgetFinalFrame()
    this.#sessionCapturer.traceMode = this.#options.mode ?? 'live'
    this.#sessionCapturer.pageResourceStore.configure(this.#options)
    restoreDashboardFocus(browser, this.#options.mode)
    stampRunnerMetadata(
      this.#sessionCapturer,
      browser,
      this.#ctx.getCaptureType(),
      instanceName
    )
    if (!upstream) {
      publishConfigFile(this.#sessionCapturer)
    }
  }

  /** The driver half of session start: injection, BiDi, screencast, network and metadata. */
  async start(
    browser: WebdriverIO.Browser,
    caps: Capabilities.RequestedStandaloneCapabilities
  ) {
    /**
     * Block until injection completes BEFORE any test commands.
     * Skip on native mobile — Appium sessions don't support WebDriver BiDi
     * and the injection always fails with SevereServiceError.
     */
    if (!isAppiumSession(browser) && observesPage(this.#options.mode)) {
      try {
        await injectScriptSync(browser, this.#sessionCapturer)
      } catch (err) {
        log.error(
          `Failed to inject script at session start: ${errorMessage(err)}`
        )
      }
    }

    await attachBidi(browser, this.#sessionCapturer, this.#options.mode)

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
    this.#metadataCapture = captureSessionMetadata(
      this.#sessionCapturer,
      browser,
      this.#ctx.getCaptureType(),
      this.#options.mode
    )
    registerGetSnapshot(browser)
  }

  resetStack() {
    this.#commandStack.reset()
    // No command is in flight after a reset; without this a window stranded by a
    // spec boundary would keep dropping frames until its bound expired.
    this.#closeCommandWindow?.()
    this.#closeCommandWindow = undefined
    this.#assertionTracker.reset()
    this.#sessionCapturer.resetLastSelector()
    this.#sessionCapturer.resetRetryTracker()
  }

  beginTest() {
    this.#sessionCapturer?.networkReplay?.startTest()
    this.#frames.beginTest()
  }

  recordBoundary(specFile: string | undefined, uid: string | undefined) {
    this.#slices.recordBoundary(specFile, uid)
  }

  endTest(): Promise<void> {
    return this.#orderedReplay.endTest(() => this.#drainPage())
  }

  sendReplayReport(): Promise<void> {
    return this.#orderedReplay.sendReport(this.#sessionCapturer)
  }

  #drainPage(): Promise<void> {
    return this.#browser
      ? this.#sessionCapturer.captureTrace(this.#browser)
      : Promise.resolve()
  }

  recordPlainMatcher(cmd: CapturedAssert) {
    this.#assertionTracker.recordPlainMatcher(cmd)
  }

  beforeAssertion(params: {
    matcherName: string
    expectedValue?: unknown
  }): Promise<void> {
    if (!this.#assertionTracker.matcherPolling) {
      this.#callsThatRanCommand.delete(matcherCallKey())
    }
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

  /** Whether the running matcher call ran a spec command on this session. */
  get assertionRanCommand(): boolean {
    return this.#callsThatRanCommand.has(matcherCallKey())
  }

  discardAssertion(): void {
    this.#orderedReplay.endAssertion()
    this.#assertionTracker.discardAssertion()
  }

  hasRecordedFailure(error: unknown): boolean {
    return this.#assertionTracker.hasRecordedFailure(error)
  }

  handleOutcome(error: unknown, owner: boolean): Promise<void> {
    return this.#assertionTracker.handleOutcome(error, owner)
  }

  /** Before the outcome marks a row and the slice is flushed, so a wait or page load carries the failure rather than its last poll. */
  async closeOpenRows(error: unknown, endedAt: number) {
    if (!(await this.#hooksInFlight.settled(HOOKS_SETTLE_TIMEOUT_MS))) {
      log.warn(
        `a command hook was still running ${HOOKS_SETTLE_TIMEOUT_MS} ms after its test ended`
      )
    }
    for (const id of this.#commandStack.takeOpenRows()) {
      this.#sessionCapturer.closeOpenRow(id, error, endedAt)
    }
  }

  async emitTestArtifacts(
    uid: string | undefined,
    failed: boolean
  ): Promise<void> {
    // Requests the app made after the test's last command are only in the proxy until drained.
    await this.#nativeNetwork?.forward()
    await emitTestArtifacts(
      {
        options: this.#options,
        snapshots: this.#frames.snapshots,
        testStartWallTime: this.#ctx.getTestStartWallTime(),
        sessionId: this.#browser?.sessionId,
        outputDir: this.#outputDir,
        testMetadata: this.#ctx.testMetadata,
        attemptTracker: this.#ctx.attemptTracker,
        onArtifact: this.#recordArtifact,
        slices: this.#slices,
        screencast: this.#screencast
      },
      uid,
      failed
    )
  }

  #rows(): CommandRows {
    return {
      capturer: this.#sessionCapturer,
      stack: this.#commandStack,
      testUid: this.#ctx.getTestUid(),
      stepUid: this.#ctx.getStepUid()
    }
  }

  finalizePerScenario(): Promise<void> {
    return this.#frames.finalize()
  }

  // Not `async`: the command's frame is pushed synchronously, before any await, so its afterCommand always finds it.
  beforeCommand(
    command: string,
    args: string[],
    hook: CommandHook
  ): Promise<void> {
    const issuedByService = isServiceWork()
    return this.#hooksInFlight.track(
      runAsServiceWork(() =>
        this.#beforeCommand(command, args, hook, issuedByService)
      )
    )
  }

  async #beforeCommand(
    command: string,
    args: string[],
    hook: CommandHook,
    issuedByService: boolean
  ) {
    if (!this.#browser || isServiceProbe(command)) {
      return
    }
    if (!issuedByService && this.#assertionTracker.matcherPolling) {
      this.#callsThatRanCommand.add(matcherCallKey())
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
    const topFrame = enterCommand(
      this.#rows(),
      this.#options.mode,
      hook,
      command,
      args,
      issuedByService
    )
    const placing = placeInOrder(
      { capturer: this.#sessionCapturer, stack: this.#commandStack },
      this.#orderedReplay,
      this.#browser,
      command,
      topFrame,
      issuedByService
    )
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
    if (
      topFrame !== undefined &&
      this.#frames.capturesBefore(this.#browser, command)
    ) {
      await this.#frames.capturePreAction(this.#browser, command)
    }
    this.#frames.countScreenChange(command, issuedByService)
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

  #noteLocator(command: string, args: unknown[]) {
    if (
      LOCATOR_COMMANDS.includes(command) &&
      typeof args[0] === 'string' &&
      args[0]
    ) {
      this.#sessionCapturer.noteResolvedSelector(args[0])
    }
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
    this.#noteLocator(command, args)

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
          this.#ctx.getTestUid(),
          this.#ctx.getStepUid(),
          nesting,
          frame.pageSeq
        )
        this.#frames.noteAction(command, this.#browser.sessionId)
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

  /** The session-end export: the last action's result, the screencast and the trace. */
  async finalizeSession() {
    const browser = this.#browser
    if (!browser) {
      return
    }
    // The last action's result is captured by the NEXT action's pre-capture, so
    // a session that ends without one — a standalone run has no per-test hook to
    // finalize on — would lose it. A framework run has already finalized per
    // test; there this only re-captures the same timestamp and merges.
    await this.finalizePerScenario()
    await this.#nativeNetwork?.forward()
    await this.#screencast.finalize(browser.sessionId)
    await finalizeTraceExport(this.#traceContext(browser))
  }

  async cleanup() {
    if (this.#browser) {
      // Its collector preload too: each new document runs every preload still registered, and the first collector stays.
      await this.#sessionCapturer.removePreload(this.#browser)
    }
    this.#sessionCapturer.cleanup()
  }

  /**
   * Called by WebdriverIO after browser.reloadSession() completes. The old
   * session (and its CDP connection) is destroyed at this point, so both the
   * page instrumentation and the screencast have to be re-armed for the new one.
   */
  async onReload(oldSessionId: string) {
    // reloadSession starts a fresh session with no preload script (BiDi preload
    // scripts are per-session), so DOM-mutation capture would silently stop
    // after the first session — every post-reload scenario would replay the
    // prior session's last DOM. Re-arm capture for the new session here,
    // independent of screencast, so it runs before that early-returns.
    this.#sessionCapturer.resetScriptInjection()
    this.#frames.forgetFinalFrame()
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
    if (this.#browser) {
      await armReplay(this.#browser, this.#sessionCapturer)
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
    return resolveAdapterOutputDir({
      userConfiguredDir: opts?.outputDir || opts?.rootDir
    })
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
