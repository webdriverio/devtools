/**
 * Session lifecycle for the Selenium plugin — driver bringup, per-driver
 * capture wiring (metadata + screencast + BiDi), per-driver teardown, and
 * end-of-run shutdown.
 *
 * Extracted from `index.ts` to keep that file under the file-size cap. The
 * plugin passes itself as a `SessionLifecycleCtx` — a narrow interface
 * exposing only the fields and methods these helpers need.
 */

import logger from '@wdio/logger'
import {
  announceTraces,
  collectSuiteTestMetadata,
  errorMessage,
  finalizeScreencast,
  finalizeTraceExport,
  findFlushableRange,
  flushRangeLogged,
  recordSliceBoundary as coreRecordSliceBoundary,
  recordSpecBoundary as coreRecordSpecBoundary,
  registerCollectorPreload,
  resolveAdapterOutputDir,
  seleniumInterceptTransport,
  startNetworkReplay,
  startPayloadSpill,
  type PayloadSpill,
  stopNetworkReplay,
  type SpecBoundaryContext,
  type SpecRange,
  type TraceArtifact,
  type TraceExportContext
} from '@wdio/devtools-core'
import type { TraceResourcesMode } from '@wdio/devtools-shared'
import { TIMING } from './constants.js'
import { SessionCapturer } from './session.js'
import { TestReporter } from './reporter.js'
import { SuiteManager } from './helpers/suiteManager.js'
import { ScreencastRecorder } from './screencast.js'
import { buildDriverMetadata } from './helpers/driverMetadata.js'
import { attachBidiHandlers, buildBidiSinks } from './bidi.js'
import { getDriverOriginals } from './driverPatcher.js'
import { noteSessionImplicitWait, prepareReplaySession } from './order-mark.js'
import { runDashboard, runnerPid } from './helpers/sharedDashboard.js'
import { closeDashboard } from './helpers/dashboardLauncher.js'
import { gracefulShutdown } from './helpers/processHooks.js'
import { isRunnerless } from './helpers/runtime.js'
import {
  capturesTrace,
  startsBackend,
  observesPage
} from '@wdio/devtools-shared'
import type {
  ActionSnapshot,
  DetectedRunner,
  DevToolsMode,
  Metadata,
  ScreencastFrame,
  ScreencastOptions,
  SeleniumDriverLike,
  TraceFormat,
  TraceGranularity,
  TraceRetentionPolicy,
  TraceVideoPolicy
} from './types.js'
import type { TestManager } from './helpers/testManager.js'

const log = logger('@wdio/selenium-devtools:session-lifecycle')

export interface SessionLifecycleCtx {
  readonly options: {
    hostname: string
    port: number
    openUi: boolean
    captureScreenshots: boolean
    rerunCommand?: string
    mode: DevToolsMode
    traceFormat?: TraceFormat
    traceGranularity?: TraceGranularity
    tracePolicy?: TraceRetentionPolicy
    filmstrip?: boolean
    traceResources?: TraceResourcesMode
    video?: TraceVideoPolicy
    emitArtifactsManifest?: boolean
  }
  readonly screencastOptions: Readonly<ScreencastOptions>
  /** The JS test runner `detectRunner` found (mocha/jest/cucumber). Distinct
   *  from `Metadata.runner`, which names this adapter for every one of them. */
  readonly detectedRunner: DetectedRunner
  readonly rerunTemplate: string | undefined
  readonly launchCommand: string | undefined
  readonly isReuse: boolean
  readonly finalized: boolean
  interceptRequestedFor(driver: SeleniumDriverLike): boolean

  driver: SeleniumDriverLike | undefined
  sessionCapturer: SessionCapturer | undefined
  /** Keeps a session trace's screenshots, frames and bodies on disk instead of in memory. */
  payloadSpill: PayloadSpill | undefined
  testReporter: TestReporter | undefined
  suiteManager: SuiteManager | undefined
  testManager: TestManager | undefined
  screencast: ScreencastRecorder | undefined
  sessionId: string | undefined
  testFilePath: string | undefined
  keepAliveTimer: ReturnType<typeof setInterval> | undefined

  // Per-action snapshots, trace mode only; filled by queueActionSnapshot.
  readonly actionSnapshots: ActionSnapshot[]
  readonly snapshotCaptures: Promise<void>[]

  // Per-spec trace tracking (populated at spec file boundaries).
  readonly specRanges: SpecRange[]
  readonly flushedSpecs: Set<string>
  // In-flight per-test eager flushes (test granularity); awaited at finalize
  // so the last test's write completes before the process exits.
  readonly traceFlushes: Promise<unknown>[]
  // Every trace/video artifact seen this run, for the end-of-run manifest.
  readonly artifacts: TraceArtifact[]
  // Dense filmstrip frames accumulated across drivers (filmstrip option only).
  readonly filmstripFrames: ScreencastFrame[]

  setFinalized(v: boolean): void
  ensureBackendStarted(): Promise<void>
  flushPendingTestActions(): void
  resetRetryTracker(): void
  clearKeepAlive(): void
}

function startSessionSpill(ctx: SessionLifecycleCtx): PayloadSpill | undefined {
  return startPayloadSpill({
    mode: ctx.options.mode,
    granularity: ctx.options.traceGranularity,
    // The spill reads only the context's capture lists, never its session id.
    context: () =>
      ctx.sessionCapturer &&
      buildTraceExportContext(ctx, ctx.sessionCapturer, '', ctx.testFilePath),
    log: (level, message) => log[level](message)
  })
}

export async function onDriverCreated(
  ctx: SessionLifecycleCtx,
  driver: SeleniumDriverLike
): Promise<void> {
  const driverReadyTs = Date.now()
  await ctx.ensureBackendStarted()

  if (ctx.driver === driver) {
    return
  }

  // Fresh-driver-per-test: re-target capturer; reuse suite/reporter/testManager.
  if (ctx.driver || ctx.sessionCapturer) {
    log.info('New driver detected — re-targeting capturer for next test')
    ctx.driver = driver
    ctx.sessionCapturer?.setDriver(driver)
    await initPerDriverCapture(ctx, driver, driverReadyTs)
    return
  }

  ctx.driver = driver
  // Without a backend there's nothing to forward events to — pass an empty
  // opts bag so SessionCapturerBase skips its WS init.
  ctx.sessionCapturer = new SessionCapturer(
    {
      ...(startsBackend(ctx.options.mode)
        ? { hostname: ctx.options.hostname, port: ctx.options.port }
        : {}),
      captureOutput: observesPage(ctx.options.mode)
    },
    driver
  )
  ctx.sessionCapturer.pageResourceStore.configure(ctx.options)
  ctx.payloadSpill ??= startSessionSpill(ctx)
  // Dashboard closed AFTER tests finished → wind the runner down so the user
  // doesn't have to Ctrl+C. Ignore during a live run: a momentary reconnect
  // blip during tests must not abort them.
  ctx.sessionCapturer.setClientDisconnectedHandler(() => {
    if (ctx.finalized) {
      void gracefulShutdown(
        ctxPluginRef(ctx) as Parameters<typeof gracefulShutdown>[0],
        process.exitCode ?? 0
      )
    }
  })
  await ctx.sessionCapturer.waitForConnection(TIMING.UI_CONNECTION_WAIT)

  ctx.testReporter = new TestReporter((suitesData) => {
    ctx.sessionCapturer?.sendUpstream('suites', suitesData)
  })
  ctx.suiteManager = new SuiteManager(ctx.testReporter)
  ctx.flushPendingTestActions()

  await initPerDriverCapture(ctx, driver, driverReadyTs)
}

// gracefulShutdown signature takes the whole plugin instance, not the ctx.
// We pass the plugin through ctx's closure by attaching it under a symbol.
const PLUGIN_REF = Symbol.for('@wdio/selenium-devtools/plugin-ref')
export function setPluginRef(ctx: SessionLifecycleCtx, plugin: unknown): void {
  ;(ctx as unknown as Record<symbol, unknown>)[PLUGIN_REF] = plugin
}
function ctxPluginRef(ctx: SessionLifecycleCtx): unknown {
  return (ctx as unknown as Record<symbol, unknown>)[PLUGIN_REF]
}

/** Record a screencast this driver? Live mode: `screencast.enabled`. Trace mode:
 *  a non-`off` per-test `video` policy or `filmstrip` — both feed the recorder
 *  even though live screencast is off in trace mode (parity with the service). */
function shouldRecordScreencast(ctx: SessionLifecycleCtx): boolean {
  const mode = ctx.options.mode
  if (capturesTrace(mode)) {
    return (
      (!!ctx.options.video && ctx.options.video !== 'off') ||
      !!ctx.options.filmstrip
    )
  }
  return startsBackend(mode) && !!ctx.screencastOptions.enabled
}

async function initPerDriverCapture(
  ctx: SessionLifecycleCtx,
  driver: SeleniumDriverLike,
  driverReadyTs: number
): Promise<void> {
  if (!ctx.sessionCapturer) {
    return
  }

  const { sessionId, metadata } = await buildDriverMetadata({
    driver,
    driverReadyTs,
    detectedRunner: ctx.detectedRunner,
    rerunCommand: ctx.options.rerunCommand,
    rerunTemplate: ctx.rerunTemplate,
    launchCommand: ctx.launchCommand,
    observePage: observesPage(ctx.options.mode)
  })
  ctx.sessionId = sessionId
  if (metadata) {
    // buildDriverMetadata returns a Record-shaped payload; the relevant
    // Metadata fields (sessionId, capabilities, viewport, ...) are present
    // at runtime but TS can't prove the discriminant `type`.
    ctx.sessionCapturer.metadata = metadata as unknown as Metadata
    ctx.sessionCapturer.sendUpstream('metadata', metadata)
  }

  // Parallel — serial attach misses frames on fast tests.
  const wantScreencast = shouldRecordScreencast(ctx)
  const screencastPromise = wantScreencast
    ? (async () => {
        try {
          ctx.screencast = new ScreencastRecorder(ctx.screencastOptions)
          await ctx.screencast.start(driver)
        } catch (err) {
          log.warn(`Screencast start failed: ${errorMessage(err)}`)
        }
      })()
    : Promise.resolve()

  // Before the test's first command: a find under an implicit wait set in the capabilities waits on the page too.
  await noteSessionImplicitWait(driver)
  // Ahead of the collector's preload, which reads the replay's guard and switch at document start.
  await prepareReplaySession(ctx.sessionCapturer, driver, ctx.options.mode)
  await Promise.all([
    screencastPromise,
    attachBidi(ctx, driver),
    registerPreload(ctx, driver),
    startNativeNetwork(ctx, ctx.sessionCapturer!, driver)
  ])
  // Sequential after the attach: racing selenium-webdriver's getBidi() cache opens a second websocket.
  await startLiveShots(ctx, ctx.sessionCapturer!, driver)
  ctx.sessionCapturer!.networkReplay = await startNetworkReplay(
    () => seleniumInterceptTransport(driver),
    (level, message) => log[level](message),
    Boolean(ctx.testManager?.getCurrentTest()),
    ctx.sessionCapturer!.metadata?.capabilities,
    ctx.sessionCapturer!.replayedRequests
  )
}

/** Only a live run's rows carry a screenshot of their own; a trace's pictures are its per-action snapshots. */
async function startLiveShots(
  { options }: SessionLifecycleCtx,
  capturer: SessionCapturer,
  driver: SeleniumDriverLike
): Promise<void> {
  if (options.captureScreenshots && startsBackend(options.mode)) {
    await capturer.startRowShots(driver)
  }
}

/** Through the unpatched `executeScript`, so the plugin's commands never render as action rows. */
function startNativeNetwork(
  ctx: SessionLifecycleCtx,
  capturer: SessionCapturer,
  driver: SeleniumDriverLike
): Promise<void> {
  if (!observesPage(ctx.options.mode)) {
    return Promise.resolve()
  }
  const exec = getDriverOriginals().executeScript
  return capturer.nativeNetwork.start({
    requested: ctx.interceptRequestedFor(driver),
    capabilities: capturer.metadata?.capabilities,
    execute: exec && ((script, args) => exec(driver, script, ...args)),
    unavailableReason: "selenium-webdriver's executeScript was not patched"
  })
}

/** Route this driver's console/network through BiDi, which suppresses the
 *  script-injected equivalents so neither stream double-reports. */
async function attachBidi(
  ctx: SessionLifecycleCtx,
  driver: SeleniumDriverLike
): Promise<void> {
  if (!observesPage(ctx.options.mode)) {
    return
  }
  try {
    const attached = await attachBidiHandlers(
      driver,
      buildBidiSinks(ctx.sessionCapturer!),
      ctx.sessionCapturer!.captureCalls
    )
    if (attached) {
      ctx.sessionCapturer!.bidiActive = true
      log.info(
        '✓ BiDi subscribed; script-injected console/network suppressed once its events arrive'
      )
    }
  } catch (err) {
    log.warn(`BiDi attach threw: ${errorMessage(err)}`)
  }
}

/**
 * Register the collector to run at document-start, so every document — including
 * the ones a navigation creates without us noticing — instruments and anchors
 * itself before any of its own script runs.
 *
 * Awaited as part of the per-driver bringup, which the patched `build()`
 * thenable waits on: registering after the first `get` would leave that document
 * on the `<script>` path it exists to replace. Self-degrades to per-document
 * `<script>` injection when the session carries no BiDi channel.
 */
function registerPreload(
  ctx: SessionLifecycleCtx,
  driver: SeleniumDriverLike
): Promise<void> {
  if (!observesPage(ctx.options.mode)) {
    return Promise.resolve()
  }
  const capturer = ctx.sessionCapturer
  if (!capturer) {
    return Promise.resolve()
  }
  return registerCollectorPreload(
    driver,
    (level, message) => log[level](message),
    capturer.captureCalls
  ).then((registered) => {
    capturer.preloadRegistered = registered
  })
}

export async function onDriverEnd(ctx: SessionLifecycleCtx): Promise<void> {
  // Drain the live page's mutations before the driver quits — onDriverEnd runs
  // (via onBeforeQuit) while the session is still alive, so the final page's
  // DOM + field edits reach capturer.mutations before the trace is written (in
  // live mode, before the dashboard loses the session).
  // Gated on ctx.driver so the post-quit onDriverEnd call skips a dead session.
  if (ctx.driver && ctx.sessionCapturer) {
    // A replayed run's intercepts and ordered-replay preload end with it; the ordered replay logs what it released.
    await stopNetworkReplay((level, message) => log[level](message))
    await ctx.sessionCapturer.settleBeforeQuit()
    await ctx.sessionCapturer.nativeNetwork.forward()
    // Anchored: a run ending on a navigation (logout → /login as the last
    // action) leaves the destination's async initial anchor unrun at teardown.
    // Live mode goes through the post-command queue instead, so the drains
    // still in flight land before the session goes away.
    const mode = ctx.options.mode
    if (capturesTrace(mode)) {
      await ctx.sessionCapturer.captureTrace(true)
    } else if (startsBackend(mode)) {
      await ctx.sessionCapturer.drainAfterLiveCommand()
    }
    await settlePageResources(ctx)
  }
  if (ctx.screencast && ctx.sessionId) {
    if (!startsBackend(ctx.options.mode)) {
      // Trace mode: the video is emitted per-test (sliced in #emitTestArtifacts)
      // and there's no dashboard to receive a session recording — just stop the
      // recorder to release resources; never encode an orphan session webm.
      await ctx.screencast.stop()
    } else {
      await finalizeScreencast({
        recorder: ctx.screencast,
        sessionId: ctx.sessionId,
        filenamePrefix: 'selenium-video',
        outputDir: resolveAdapterOutputDir({
          testFilePath: ctx.testFilePath
        }),
        captureFormat: ctx.screencastOptions.captureFormat,
        sendUpstream: (scope, data) =>
          ctx.sessionCapturer?.sendUpstream(scope, data),
        onLog: (level, message) => log[level](message)
      })
    }
  }
  // Drain this driver's frames into the run-wide buffer while the recorder is
  // still alive — the finalize context is built after screencast is nulled.
  if (ctx.options.filmstrip && ctx.screencast) {
    ctx.filmstripFrames.push(...ctx.screencast.frames)
  }
  ctx.sessionCapturer?.nativeNetwork.stop()
  ctx.driver = undefined
  ctx.screencast = undefined
  ctx.sessionId = undefined
  ctx.resetRetryTracker()
}

/** Final teardown. Idempotent. */
export async function onSessionEnd(ctx: SessionLifecycleCtx): Promise<void> {
  if (ctx.finalized) {
    return
  }
  ctx.setFinalized(true)
  const shutdownStart = Date.now()
  // Capture for the trace.zip write before onDriverEnd clears ctx state.
  const capturerAtStart = ctx.sessionCapturer
  const testFilePathAtStart = ctx.testFilePath
  try {
    await onDriverEnd(ctx).catch(() => {})

    closeRunTracking(ctx)

    await writeTraceIfNeeded(ctx, capturerAtStart, testFilePathAtStart)
    ctx.payloadSpill?.dispose()
    ctx.payloadSpill = undefined

    if (capturerAtStart) {
      logSessionSummary(ctx)
    } else if (runDashboard(process.pid)) {
      log.info('The dashboard stays open until you close its window')
    }
    ctx.sessionCapturer?.cleanup()
    announceTraces(ctx.artifacts)

    const mode = ctx.options.mode
    // In a parallel run nothing waits: the runner ends its workers itself, and the dashboard stays open without them.
    if (
      capturerAtStart &&
      runnerPid() === undefined &&
      ctx.options.openUi &&
      startsBackend(mode) &&
      !ctx.isReuse
    ) {
      handleInteractivePath(ctx, shutdownStart)
      return
    }

    // No UI to wait for (trace or telemetry): close the WS so the backend can wind
    // down naturally. process.exit is avoided — Jest/runners may treat
    // forced exits as failures.
    if (!startsBackend(mode) && !ctx.isReuse) {
      try {
        await ctx.sessionCapturer?.closeWebSocket()
      } catch {
        /* best-effort */
      }
      log.info(`🛑 Shutdown complete (${Date.now() - shutdownStart}ms)`)
      return
    }

    // Non-interactive path (no dashboard or rerun child). Don't close the
    // WS yet: this `onSessionEnd` is reached via the patched `driver.quit()`
    // (cucumber's per-scenario `After` hook), but the runner's
    // `onScenarioEnd` hook fires AFTER `After`. Closing the WS here would
    // drop the final state update. Defer the close to `beforeExit`/`exit`,
    // by which time every post-quit runner hook has flushed.
    log.info(`🛑 Session ended (${Date.now() - shutdownStart}ms)`)
  } catch (err) {
    log.warn(`Cleanup error: ${errorMessage(err)}`)
  }
}

/**
 * A plain script ends exactly once, here, so its synthetic test and root suite
 * close now. Under a runner the root is finalized by `finalizeTestRun`, since
 * `root.end` tells the dashboard's rerun tracker the feature has finished.
 */
function closeRunTracking(ctx: SessionLifecycleCtx): void {
  if (isRunnerless(ctx.detectedRunner)) {
    ctx.testManager?.closeSessionTest()
    ctx.suiteManager?.finalize()
  } else {
    ctx.testManager?.finalizeSession()
  }
  ctx.testReporter?.updateSuites()
}

/**
 * Assemble the framework-agnostic trace-export context from the selenium
 * session state. `resolveOutputDir` writes per-spec traces next to the spec
 * file and the session trace next to the run's first test file. Test metadata
 * is recomputed from the suite tree so a boundary flush sees the current tree.
 */
export function buildTraceExportContext(
  ctx: SessionLifecycleCtx,
  capturer: SessionCapturer,
  sessionId: string,
  testFilePath: string | undefined
): TraceExportContext {
  const roots = ctx.suiteManager?.getRootSuites() ?? []
  return {
    mode: ctx.options.mode,
    policy: ctx.options.tracePolicy,
    granularity: ctx.options.traceGranularity,
    format: ctx.options.traceFormat,
    capturer,
    actionSnapshots: ctx.actionSnapshots,
    // Accumulated (ended-driver) frames plus the live recorder's — a mid-run
    // per-spec/per-test flush fires before onDriverEnd drains the recorder, so
    // its frames aren't in filmstripFrames yet; the core windows per slice.
    screencastFrames: ctx.options.filmstrip
      ? [...ctx.filmstripFrames, ...(ctx.screencast?.frames ?? [])]
      : undefined,
    accumulatedFrames: ctx.filmstripFrames,
    sessionId,
    testMetadata: collectSuiteTestMetadata(roots),
    // TestStats.retries carries the per-test attempt (Mocha authoritative,
    // other runners heuristic), so retry-aware policies can trust it.
    attemptInfoAvailable: true,
    // Per-attempt outcome ledger, retry-stable-keyed so a test's attempts
    // group as one test. Without it, session/spec retention reads the
    // per-attempt suite-node metadata — which sees a fail-then-pass as two
    // separate one-shot tests and over-retains it under retain-on-failure.
    outcomes: ctx.testManager?.attemptOutcomes,
    ranges: ctx.specRanges,
    flushed: ctx.flushedSpecs,
    resolveOutputDir: (range) =>
      resolveAdapterOutputDir({
        testFilePath: range ? range.specFile : testFilePath
      }),
    awaitPending: [...ctx.snapshotCaptures, ...ctx.traceFlushes],
    pendingCaptures: ctx.snapshotCaptures,
    log: (level, msg) => log[level](msg),
    // Off by default; explicit option wins, else auto-enable when an
    // allure-js-commons runtime is active (the same signal the Allure sink uses).
    emitManifest:
      ctx.options.emitArtifactsManifest ??
      !!(globalThis as { allureTestRuntime?: unknown }).allureTestRuntime,
    collectedArtifacts: ctx.artifacts,
    onArtifact: (a) => ctx.artifacts.push(a)
  }
}

/** Narrow view of the lifecycle ctx that the core boundary recorder needs. */
function boundaryContext(
  ctx: SessionLifecycleCtx,
  capturer: SessionCapturer
): SpecBoundaryContext {
  return {
    specRanges: ctx.specRanges,
    flushedSpecs: ctx.flushedSpecs,
    capturer,
    // Stamped onto the range so its own flush waits for exactly these.
    pendingCaptures: ctx.snapshotCaptures
  }
}

/**
 * Record a trace-slice boundary for the active granularity, called from the
 * plugin's startTest / startScenario. `spec` keys by spec file (flushing the
 * previous spec lazily at the next boundary); `test` keys by the just-started
 * marked test's uid so each test — and each retry, which selenium gives a
 * distinct uid — becomes its own slice. No-op for `session`.
 */
export function recordTraceBoundary(
  ctx: SessionLifecycleCtx,
  specFile: string | undefined
): void {
  if (ctx.options.traceGranularity === 'test') {
    recordTestBoundary(ctx, specFile)
    return
  }
  if (specFile) {
    recordSpecBoundary(ctx, specFile)
  }
}

/**
 * Record a spec-file boundary and lazily flush the previous spec's trace if it
 * hasn't been written yet. `coreRecordSpecBoundary` no-ops for non-spec
 * granularities, so this only records under `spec`.
 */
function recordSpecBoundary(ctx: SessionLifecycleCtx, specFile: string): void {
  if (!ctx.sessionCapturer) {
    return
  }
  const prevRange = coreRecordSpecBoundary(
    boundaryContext(ctx, ctx.sessionCapturer),
    specFile,
    ctx.options.traceGranularity
  )
  const sessionId = ctx.sessionCapturer.metadata?.sessionId
  if (!prevRange || !sessionId) {
    return
  }
  void flushRangeLogged(
    buildTraceExportContext(
      ctx,
      ctx.sessionCapturer,
      sessionId,
      ctx.testFilePath
    ),
    prevRange
  )
}

/**
 * Record a per-test boundary keyed by the currently-active marked test's uid.
 * The first test's startTest fires before the driver exists (no capturer yet),
 * so flushPendingTestActions re-invokes this once capture is live; a replay
 * finds its attempt already recorded and is skipped, while a retry is a new slice.
 */
function recordTestBoundary(
  ctx: SessionLifecycleCtx,
  specFile: string | undefined
): void {
  const test = ctx.testManager?.getCurrentTest()
  const testUid = test?.uid
  const file = specFile ?? ctx.testFilePath
  if (!ctx.sessionCapturer || !testUid || !file) {
    return
  }
  const recorded = ctx.specRanges.filter((r) => r.testUid === testUid).length
  if (recorded > (test?.retries ?? 0)) {
    return
  }
  coreRecordSliceBoundary(
    boundaryContext(ctx, ctx.sessionCapturer),
    'test',
    file,
    testUid
  )
}

/**
 * Eager-flush the just-ended test's trace slice (test granularity), after
 * endTest has finalized its state so collectSuiteTestMetadata sees the final
 * outcome. flushRangeTrace dedupes by key, so finalizeTraceExport won't
 * re-write it; the promise is tracked so finalize awaits the last write.
 * Returns the produced artifact so the plugin can attach the retained slice to
 * Allure within the still-open per-test hook; undefined when nothing flushed.
 */
export function flushCurrentTestTrace(
  ctx: SessionLifecycleCtx
): Promise<TraceArtifact | undefined> {
  const capturer = ctx.sessionCapturer
  if (!capturer) {
    return Promise.resolve(undefined)
  }
  if (ctx.options.traceGranularity !== 'test') {
    return capturer.nativeNetwork.forward().then(() => undefined)
  }
  const sessionId = capturer.metadata?.sessionId
  // Chosen before any await: an unawaited cucumber AfterStep lets the next step record its boundary meanwhile.
  const currentRange = findFlushableRange(ctx.specRanges)
  if (!sessionId || currentRange?.testUid === undefined) {
    return Promise.resolve(undefined)
  }
  const testFilePath = ctx.testFilePath
  const write = () =>
    flushRangeLogged(
      buildTraceExportContext(ctx, capturer, sessionId, testFilePath),
      currentRange
    )
  // A request the app made after the test's last command is only in the proxy until drained.
  const flush = capturer.nativeNetwork.active
    ? capturer.nativeNetwork.forward().then(write)
    : write()
  ctx.traceFlushes.push(flush)
  return flush
}

async function writeTraceIfNeeded(
  ctx: SessionLifecycleCtx,
  capturer: SessionCapturer | undefined,
  testFilePath: string | undefined
): Promise<void> {
  const sessionId = capturer?.metadata?.sessionId
  if (startsBackend(ctx.options.mode) || !capturer || !sessionId) {
    return
  }
  await finalizeTraceExport(
    buildTraceExportContext(ctx, capturer, sessionId, testFilePath)
  )
}

function logSessionSummary(ctx: SessionLifecycleCtx): void {
  const capturer = ctx.sessionCapturer
  // A written trace slice frees its entries, so count those too.
  const cmdCount =
    (capturer?.commandsLog.length ?? 0) + (capturer?.released.commands ?? 0)
  const consoleCount =
    (capturer?.consoleLogs.length ?? 0) + (capturer?.released.console ?? 0)
  const networkCount =
    (capturer?.networkRequests.length ?? 0) + (capturer?.released.network ?? 0)
  log.info(
    `📊 Session summary — ${cmdCount} command(s), ${networkCount} network request(s), ${consoleCount} console log(s)`
  )
}

function handleInteractivePath(
  ctx: SessionLifecycleCtx,
  shutdownStart: number
): void {
  log.info(
    `💡 Tests complete — DevTools UI: http://${ctx.options.hostname}:${ctx.options.port}`
  )
  log.info('🔵 Close the DevTools browser window (or press Ctrl+C) to finish')
  ctx.keepAliveTimer = setInterval(() => {}, 60 * 60 * 1000)
  ctx.sessionCapturer?.setClientDisconnectedHandler(() => {
    log.info('Dashboard closed — shutting down')
    ctx.clearKeepAlive()
    void completeShutdown(ctx, shutdownStart)
  })
}

/**
 * Final cleanup once the user has closed the dashboard browser. Drives the
 * remaining teardown explicitly and exits — the natural event-loop
 * drain doesn't fire reliably because the detached backend's own close
 * races with the worker WS close.
 */
export async function completeShutdown(
  ctx: SessionLifecycleCtx,
  shutdownStart: number
): Promise<void> {
  try {
    await ctx.sessionCapturer?.closeWebSocket()
  } catch {
    /* best-effort */
  }
  closeDashboard()
  log.info(`🛑 Shutdown complete (${Date.now() - shutdownStart}ms)`)
  // Cucumber has already left its result here; an explicit 0 would hide failed tests.
  process.exit(process.exitCode ?? 0)
}

/** Drains until the page's stylesheet and font reads finish, before a trace slice or the session's end; a no-op in live mode. */
export async function settlePageResources(
  ctx: Pick<SessionLifecycleCtx, 'driver' | 'sessionCapturer'>
): Promise<void> {
  const capturer = ctx.sessionCapturer
  if (ctx.driver && capturer) {
    await capturer.pageResourceStore.settle(() => capturer.captureTrace(true))
  }
}
