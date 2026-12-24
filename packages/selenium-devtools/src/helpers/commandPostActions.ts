import logger from '@wdio/logger'
import {
  CAPTURE_PERFORMANCE_SCRIPT,
  applyPerformanceData,
  errorMessage,
  isSessionGoneError,
  mapAssertCommand,
  toError,
  type CapturedPerformancePayload,
  type RetryTracker
} from '@wdio/devtools-core'
import {
  capturesTrace,
  skipsCapture,
  startsBackend,
  type CaptureTrigger,
  observesPage
} from '@wdio/devtools-shared'
import { ELEMENT_LOCATOR_METHODS } from '../constants.js'
import { getDriverOriginals, getElementOriginals } from '../driverPatcher.js'
import { captureOrReplaceCommand } from './captureOrReplaceCommand.js'
import { captureActionSnapshot } from '../action-snapshot.js'
import type { SessionCapturer } from '../session.js'
import type { TestManager } from './testManager.js'
import { isRunnerless } from './runtime.js'
import type {
  ActionSnapshot,
  CapturedCommand,
  CommandLog,
  DetectedRunner,
  DevToolsMode,
  SeleniumDriverLike
} from '../types.js'

const log = logger('@wdio/selenium-devtools:commandPostActions')

/** Element commands that edit the current document (field values, form state).
 *  After these we drain the collector so the edits land in the mutation stream
 *  before a navigation (e.g. a submit click) discards the page. */
const DOM_MUTATING_ELEMENT_COMMANDS = new Set([
  'click',
  'sendKeys',
  'clear',
  'submit'
])

/**
 * Helpers that run AFTER an `onCommand` capture/replace has fired. Kept out
 * of the plugin class so the hot path stays readable and these are easier to
 * test in isolation.
 */

/**
 * For `findElement` / `findElements` commands, replace the opaque WebElement
 * result with a "<tag>\"text\"" preview the UI can render. Uses the
 * unwrapped element methods so the probes don't appear as phantom commands.
 */
export async function enrichFindResult(
  capturer: SessionCapturer,
  rawResult: unknown,
  entry: CommandLog,
  ts: number
): Promise<void> {
  const els = getElementOriginals()
  const getTagName = els.getTagName
  const getText = els.getText
  if (!getTagName || !getText) {
    return
  }
  try {
    const elements = Array.isArray(rawResult) ? rawResult : [rawResult]
    const previews = await Promise.all(
      elements.slice(0, 5).map(async (el: unknown) => {
        const tag = await getTagName(el).catch(() => 'element')
        const text = await getText(el).catch(() => '')
        const trimmed = text.length > 60 ? text.slice(0, 60) + '…' : text
        return trimmed ? `<${tag}>"${trimmed}"` : `<${tag}>`
      })
    )
    const more = elements.length > 5 ? `, +${elements.length - 5} more` : ''
    const enriched = Array.isArray(rawResult)
      ? `[${previews.join(', ')}${more}]`
      : previews[0]
    entry.result = enriched
    capturer.sendReplaceCommand(ts, entry)
  } catch {
    // Element detached / stale — leave the original `<WebElement>` text.
  }
}

/**
 * On navigation commands, drain the page-side collector and capture Performance
 * API data onto the command entry, plus browser logs. Errors are logged unless
 * the session has already finalized (post-quit errors are expected and
 * uninteresting).
 *
 * Returns its promise so the caller can TRACK it: under the fallback injection
 * this work is four sequential driver round trips (probe, append, readiness
 * poll, drain), which against Appium is seconds rather than the milliseconds a
 * desktop driver costs. Untracked, a per-test slice flushed at `afterEach` had
 * nothing to wait for and was written before the collector existed — measured
 * on a mobile-web run, the probe for a test's own navigation returned after
 * that test had already ended, and every slice carried no DOM at all.
 *
 * When `entry` is provided, the shared `CAPTURE_PERFORMANCE_SCRIPT` runs
 * against the driver and attaches navigation / resources / cookies /
 * documentInfo onto the entry — same shape nightwatch and service produce
 * via `applyPerformanceData`.
 */
export function captureNavigationTrace(
  capturer: SessionCapturer,
  isFinalized: () => boolean,
  entry?: CommandLog,
  args?: unknown[],
  driver?: unknown
): Promise<void> {
  return (async () => {
    try {
      // Fallback path: an appended `<script>` dies with its document, so every
      // navigation needs it back. Under the document-start preload the
      // destination instrumented itself before any of its own script ran, and
      // re-injecting would only cost a round trip.
      if (!capturer.preloadRegistered) {
        await capturer.injectScript()
      }
      // Drained BEFORE the performance read, which sits on a 500ms settle: the
      // drain is what moves the destination's DOM anchor out of the page and
      // into the trace, and the page can be gone by the time that settle ends.
      // Anchored, because the fallback path's freshly injected collector anchors
      // asynchronously and an unanchored drain would beat it. Which action owns
      // the anchor is derived from the anchor's own document birth time at
      // ingest, not from this call.
      await capturer.captureTrace(true)
      if (entry && driver) {
        await capturePerformance(capturer, driver, entry, args)
      }
      if (!capturer.bidiActive) {
        await capturer.captureBrowserLogs()
      }
    } catch (err) {
      if (!isFinalized()) {
        log.warn(`Trace capture failed: ${errorMessage(err)}`)
      }
    }
  })()
}

async function capturePerformance(
  capturer: SessionCapturer,
  driver: unknown,
  entry: CommandLog,
  args: unknown[] | undefined
): Promise<void> {
  const exec = getDriverOriginals().executeScript
  // Page script, and the 500 ms settle below would be spent to reach a
  // document that does not exist.
  if (!exec || capturer.isNativeAppSession) {
    return
  }
  try {
    // Brief settle so navigation entries populate before we read them.
    await new Promise((resolve) => setTimeout(resolve, 500))
    const raw = (await capturer.captureCalls.read(
      () => exec(driver as SeleniumDriverLike, CAPTURE_PERFORMANCE_SCRIPT),
      'performance read'
    )) as CapturedPerformancePayload | undefined
    if (applyPerformanceData(entry, raw, args?.[0] as string | undefined)) {
      capturer.sendReplaceCommand(entry.timestamp ?? Date.now(), entry)
    }
  } catch (err) {
    const msg = errorMessage(err)
    // Session torn down between the navigation command and the deferred
    // perf-script execution — expected during teardown of the last test.
    if (isSessionGoneError(msg)) {
      return
    }
    log.warn(`Performance capture failed: ${msg}`)
  }
}

export interface OnCommandCtx {
  readonly sessionCapturer: SessionCapturer | undefined
  readonly testManager: TestManager | undefined
  readonly retryTracker: RetryTracker
  readonly options: { captureScreenshots: boolean; mode: DevToolsMode }
  readonly detectedRunner: DetectedRunner
  readonly finalized: boolean
  readonly driver: SeleniumDriverLike | undefined
  readonly actionSnapshots: ActionSnapshot[]
  readonly snapshotCaptures: Promise<void>[]
}

function attachScreenshotAsync(
  capturer: SessionCapturer,
  entry: CommandLog,
  taken: Promise<string | null>
): void {
  const ts = entry.timestamp
  const attached = taken
    .then((shot) => {
      if (shot) {
        entry.screenshot = shot
        capturer.sendReplaceCommand(ts, entry)
      }
    })
    .catch(() => {})
  capturer.track(attached)
}

/**
 * After a DOM-mutating element command (type/click/clear/submit): drain the
 * collector so the page's field edits land before the page is discarded, then —
 * on the fallback injection path only — re-inject on the destination if the
 * command navigated (a submit click), since the previous page's `<script>`
 * collector didn't survive it. Trace mode only.
 *
 * Under the document-start preload there is nothing to re-inject: a missing
 * collector is the fallback path's only signal that the document was replaced,
 * and the preload makes that signal permanently false. The destination anchored
 * itself at its own birth time, so whichever drain reaches it next places the
 * anchor correctly.
 *
 * Tracked in `snapshotCaptures` rather than left loose: the driver patcher does
 * not await `onCommand`, so this races the next command, and an untracked drain
 * could still be in flight when the trace is written — which is how a
 * navigating click's destination DOM went missing from the trace entirely.
 */
function maybeDrainAfterDomCommand(
  ctx: OnCommandCtx,
  capturer: SessionCapturer,
  cmd: CapturedCommand
): void {
  if (
    capturesTrace(ctx.options.mode) &&
    cmd.fromElement &&
    DOM_MUTATING_ELEMENT_COMMANDS.has(cmd.command) &&
    !ctx.finalized
  ) {
    ctx.snapshotCaptures.push(
      (async () => {
        // Anchor on the FIRST drain too: if the command already navigated, this
        // drain's own recovery re-injects on the destination, which then makes
        // reinjectIfNavigated see a live collector and early-return — so the
        // anchor there never runs and the destination's DOM is lost. Attributed
        // to this command so the player shows the destination for THIS action.
        await capturer.captureTrace(true)
        if (!capturer.preloadRegistered) {
          await capturer.reinjectIfNavigated()
        }
      })().catch(() => {})
    )
  }
}

/**
 * Whether a live-mode command warrants a drain — everything except the three
 * classes that can't have moved the page or already drained: a navigation
 * (`captureNavigationTrace` drains AND re-anchors it), a locator resolution
 * (reading the DOM can't change it), and a node:assert row (it never reaches
 * the browser at all). Same deny-list shape the WDIO service's live drain uses,
 * over selenium's own command vocabulary.
 */
function warrantsLiveDrain(
  capturer: SessionCapturer,
  cmd: CapturedCommand
): boolean {
  if (capturer.isNavigationCommand(cmd.command) && !cmd.fromElement) {
    return false
  }
  if ((ELEMENT_LOCATOR_METHODS as readonly string[]).includes(cmd.command)) {
    return false
  }
  return !mapAssertCommand(cmd.command)
}

/**
 * Live mode carries no per-action DOM snapshot — that costs two injected
 * scripts plus a screenshot per action and is deliberately trace-only — so the
 * dashboard replays whatever the last drain delivered. With only the navigation
 * hook draining, every row between two document loads showed the page as it
 * loaded: an unfilled form after `sendKeys`, and the destination of a
 * navigating click never anchored at all because the `<script>` collector dies
 * with its document. Mirrors the service's `#drainAfterLiveCommand`.
 */
function maybeDrainAfterLiveCommand(
  ctx: OnCommandCtx,
  capturer: SessionCapturer,
  cmd: CapturedCommand
): void {
  if (
    !startsBackend(ctx.options.mode) ||
    ctx.finalized ||
    !warrantsLiveDrain(capturer, cmd)
  ) {
    return
  }
  // Tracked in `snapshotCaptures` for the same reason the trace path is: the
  // driver patcher does not await `onCommand`, so an untracked drain can still
  // be in flight when the session is torn down.
  ctx.snapshotCaptures.push(capturer.drainAfterLiveCommand())
}

// A plain script's synthetic test starts with its first command; a runner's before-all hooks make one too.
function startRunnerlessReplay(ctx: OnCommandCtx): void {
  if (isRunnerless(ctx.detectedRunner)) {
    ctx.sessionCapturer?.networkReplay?.startTest()
  }
}

/**
 * Plugin-side handler for a single command capture event. Pulled out of the
 * plugin class so the hot path stays readable and the post-capture branches
 * (screenshot, find-result enrichment, navigation trace) are easier to test.
 */
export async function handleOnCommand(
  ctx: OnCommandCtx,
  cmd: CapturedCommand
): Promise<void> {
  const capturer = ctx.sessionCapturer
  const testManager = ctx.testManager
  if (!capturer || !testManager) {
    return
  }
  const test = testManager.getOrEnsureTest()
  if (!test || !observesPage(ctx.options.mode)) {
    return
  }
  startRunnerlessReplay(ctx)
  const error = cmd.error ? toError(cmd.error) : undefined
  // Live only: a trace's pictures are its per-action snapshots.
  const takesShot =
    ctx.options.captureScreenshots &&
    startsBackend(ctx.options.mode) &&
    !cmd.running &&
    !error
  // Asked for before the first await, so the test's next command finds it due.
  const shot = takesShot
    ? capturer.takeScreenshot(
        cmd.command,
        cmd.timestamp - (cmd.startTime ?? cmd.timestamp)
      )
    : undefined
  const entry = await captureOrReplaceCommand({
    capturer,
    retryTracker: ctx.retryTracker,
    test,
    cmd
  })
  if (cmd.running) {
    return
  }
  if (shot) {
    attachScreenshotAsync(capturer, entry, shot)
  }
  // Enrich opaque WebElement results with tag + text preview for the UI.
  if (
    !error &&
    cmd.rawResult &&
    (cmd.command === 'findElement' || cmd.command === 'findElements')
  ) {
    void enrichFindResult(capturer, cmd.rawResult, entry, entry.timestamp)
  }
  if (capturer.isNavigationCommand(cmd.command) && !cmd.fromElement) {
    // Tracked, not fired and forgotten: this is the path that instruments a
    // freshly loaded document, and a per-test flush must not write a slice
    // describing a page it has not read yet.
    ctx.snapshotCaptures.push(
      captureNavigationTrace(
        capturer,
        () => ctx.finalized,
        entry,
        cmd.args,
        ctx.driver
      )
    )
  }
  maybeDrainAfterDomCommand(ctx, capturer, cmd)
  maybeDrainAfterLiveCommand(ctx, capturer, cmd)
  queueActionSnapshot(
    ctx,
    capturer,
    cmd.command,
    entry.timestamp,
    error,
    cmd.waitScope ? 'wait-poll' : 'action'
  )
  void capturer.nativeNetwork.forward({ throttle: true })
}

/** A driver-level action sequence's page change, stamped at completion for later reads to inherit. */
export function handleActionsPerformed(ctx: OnCommandCtx): void {
  const capturer = ctx.sessionCapturer
  if (!capturer) {
    return
  }
  queueActionSnapshot(
    ctx,
    capturer,
    'performActions',
    Date.now(),
    undefined,
    'action'
  )
}

/** Fire-and-forget post-action snapshot, drained at finalize. Stamped with the
 *  logged command's timestamp, not the capture's own: the capture resolves after
 *  the command completes, and export claims snapshots by exact equality with the
 *  command timestamp (FrameSnapshotIndex.claimAfter / elementsAt). */
function queueActionSnapshot(
  ctx: OnCommandCtx,
  capturer: SessionCapturer,
  command: string,
  timestamp: number,
  error: unknown,
  trigger: CaptureTrigger
): void {
  if (!capturesTrace(ctx.options.mode) || error || !ctx.driver) {
    return
  }
  const driver = ctx.driver
  capturer.testCapture.queue(
    command,
    timestamp,
    !skipsCapture(command),
    ctx.actionSnapshots,
    ctx.snapshotCaptures,
    () =>
      captureActionSnapshot(
        driver,
        command,
        timestamp,
        capturer.nativeApp,
        trigger,
        capturer.captureCalls
      )
  )
}
