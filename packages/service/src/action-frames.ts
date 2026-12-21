import logger from '@wdio/logger'
import {
  FINAL_SNAPSHOT_COMMAND,
  mapCommandToAction,
  upsertRichestSnapshot
} from '@wdio/devtools-core'
import {
  capturesTrace,
  isWaitCommand,
  sessionHasDocument,
  skipsCapture,
  type ActionSnapshot
} from '@wdio/devtools-shared'

import type { SessionCapturer } from './session.js'
import {
  captureActionSnapshot,
  settleAfterLastAction,
  takeGuardedScreenshot
} from './action-snapshot.js'
import { inPageProbesDeadlock } from './mobile.js'
import { runAsServiceWork } from './command-stack.js'
import { INTERNAL_COMMANDS } from './constants.js'
import type { ServiceOptions } from './types.js'

const log = logger('@wdio/devtools-service')

const INITIAL_CAPTURE_MAX_ATTEMPTS = 2

interface CommandAt {
  command: string
  timestamp: number
}

/** Core returns a screenshot with no elements when the page source times out; replaying that frame would show an empty page. */
function isCompleteFrame(
  snap: ActionSnapshot | null | undefined
): snap is ActionSnapshot & { screenshot: string } {
  return Boolean(snap?.screenshot && snap.elements?.length)
}

/** A command a snapshot can be attributed to: mapped (so it has a row to
 *  render on) and not internal (several of those ARE mapped — getTitle,
 *  getUrl, execute — and a snapshot stamped at one would sit at a timestamp
 *  no row owns). Both the capture gate and the last-action scan ask this. */
function isActionCommand(command: string): boolean {
  return (
    Boolean(mapCommandToAction(command)) && !INTERNAL_COMMANDS.includes(command)
  )
}

function lastCommandWhere(
  commands: readonly CommandAt[],
  predicate: (command: string) => boolean
): CommandAt | undefined {
  for (let i = commands.length - 1; i >= 0; i--) {
    const cmd = commands[i]!
    if (isActionCommand(cmd.command) && predicate(cmd.command)) {
      return cmd
    }
  }
  return undefined
}

/** Drains until the page's resource reads finish; true when any drain since the last action anchored a new document. */
async function settlePageResources(
  capturer: SessionCapturer,
  browser: WebdriverIO.Browser
): Promise<boolean> {
  let navigated = capturer.replacedDocumentInLastDrain
  await capturer.pageResourceStore.settle(async () => {
    await capturer.captureTrace(browser, true)
    navigated ||= capturer.replacedDocumentInLastDrain
  })
  return navigated
}

export interface ActionFramesContext {
  options: ServiceOptions
  getBrowser: () => WebdriverIO.Browser | undefined
  getCapturer: () => SessionCapturer
  getTestStartWallTime: () => number
  matcherPolling: () => boolean
}

/** One session's per-action DOM snapshots: the pre-action capture, the test's final frame, and what each was taken of. */
export class ActionFrames {
  readonly #ctx: ActionFramesContext
  readonly snapshots: ActionSnapshot[] = []
  /** The slot `finalize` last captured, so `after()`'s second pass
   *  does not pay for it again. Tracked rather than scanned from
   *  the snapshots: the last action's pre-capture holds the same command
   *  and timestamp whenever the previous action ended in the same
   *  millisecond, so a scan mistook it for this slot and skipped the only
   *  capture of the last action's result. */
  #finalizedSlot?: CommandAt
  /** The sessions the last action and the last page-changing action ran on, for the final capture to check against whichever of the two it captures: a session that replaced it since (a hook's `reloadSession`) holds no page of that action. */
  #lastActionSessionId?: string
  #lastChangeSessionId?: string
  #awaitingInitialCapture = true
  #initialCaptureAttempts = 0
  #lastFinalSnapshot?: ActionSnapshot
  #userCommandsSinceFinal = 0
  #endFrameCheckDisabled = false

  constructor(ctx: ActionFramesContext) {
    this.#ctx = ctx
  }

  get #capturer(): SessionCapturer {
    return this.#ctx.getCapturer()
  }

  sessionReplaced(): boolean {
    return (
      this.#lastActionSessionId !== undefined &&
      this.#ctx.getBrowser()?.sessionId !== this.#lastActionSessionId
    )
  }

  beginTest() {
    this.#awaitingInitialCapture = true
    this.#initialCaptureAttempts = 0
  }

  noteAction(command: string, sessionId: string) {
    if (isActionCommand(command)) {
      this.#lastActionSessionId = sessionId
      if (!skipsCapture(command)) {
        this.#lastChangeSessionId = sessionId
      }
    }
  }

  async finalize() {
    const browser = this.#ctx.getBrowser()
    if (!capturesTrace(this.#ctx.options.mode) || !browser) {
      return
    }
    const { lastAction, sessionId } = this.#finalCaptureTarget()
    // A hook that reloaded or ended the session after that action (an After or
    // afterEach hook's reloadSession) leaves a blank page in its place.
    if (sessionId !== undefined && browser.sessionId !== sessionId) {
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
    await this.#capturer.captureTrace(browser, true)
    const navigated = await settlePageResources(this.#capturer, browser)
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
      await this.#captureFinalFrame(browser, navigated, command, timestamp)
    }
  }

  async #captureFinalFrame(
    browser: WebdriverIO.Browser,
    navigated: boolean,
    command: string,
    timestamp: number
  ) {
    const snap = await runAsServiceWork(async () => {
      await settleAfterLastAction(
        browser,
        navigated,
        this.#capturer.currentContext
      )
      return captureActionSnapshot(
        browser,
        command,
        timestamp,
        this.#capturer.currentContext,
        'final'
      )
    })
    if (snap) {
      // Stamped at the last action's own timestamp, where an assertion row can
      // have captured too, and resources are named by timestamp — keep only the
      // richer screenshot so a blank end-of-scenario frame cannot clobber it.
      upsertRichestSnapshot(this.snapshots, snap)
      this.#finalizedSlot = { command, timestamp }
      this.#lastFinalSnapshot = snap
      this.#userCommandsSinceFinal = 0
    }
  }

  /** The action the final capture is of, and the session it ran on: the test's last page-changing action, or its last action of any kind when it changed no page. */
  #finalCaptureTarget(): { lastAction?: CommandAt; sessionId?: string } {
    const lastChange = this.#lastCommandWhere(
      (command) => !skipsCapture(command)
    )
    if (
      lastChange &&
      lastChange.timestamp >= this.#ctx.getTestStartWallTime()
    ) {
      return { lastAction: lastChange, sessionId: this.#lastChangeSessionId }
    }
    // Scans rather than tracks a pointer: the log is run-long and never reset
    // per test, so the scan self-scopes, and a slot already filled at its own
    // boundary converges on `alreadyCaptured`.
    return {
      lastAction: this.#lastCommandWhere(() => true),
      sessionId: this.#lastActionSessionId
    }
  }

  #lastCommandWhere(
    predicate: (command: string) => boolean
  ): CommandAt | undefined {
    return lastCommandWhere(this.#capturer.commandsLog, predicate)
  }

  /** Pre-action capture: the state this action runs against, which is the state
   *  the previous action left behind. Taken before the command is issued,
   *  because that is the one moment the driver is guaranteed idle and the app
   *  at rest — a capture taken the instant a command returns catches whatever
   *  transition it started. Trace mode only.
   *
   *  Reads/waits inherit the last page-changing capture; capturing them costs a page-source round trip.
   *
   *  Not while a mobile-web Appium session has a document to probe — the
   *  re-entrant probes can deadlock a serialising driver (#374). A native
   *  session is captured normally. */
  capturesBefore(browser: WebdriverIO.Browser, command: string): boolean {
    return (
      capturesTrace(this.#ctx.options.mode) &&
      !inPageProbesDeadlock(browser, this.#capturer.currentContext) &&
      isActionCommand(command) &&
      (!skipsCapture(command) || this.#awaitingInitialCapture)
    )
  }

  async capturePreAction(browser: WebdriverIO.Browser, command: string) {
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
    const snap = await this.#preActionSnapshot(browser, command, previousEnd)
    if (snap) {
      upsertRichestSnapshot(this.snapshots, snap)
    }
    if (
      this.#awaitingInitialCapture &&
      (snap?.screenshot ||
        ++this.#initialCaptureAttempts >= INITIAL_CAPTURE_MAX_ATTEMPTS)
    ) {
      this.#awaitingInitialCapture = false
    }
  }

  /** Waits count because they exist to watch the page change underneath. */
  countScreenChange(command: string, issuedByService: boolean) {
    if (
      !issuedByService &&
      (!skipsCapture(command) || isWaitCommand(command))
    ) {
      this.#userCommandsSinceFinal++
    }
  }

  forgetFinalFrame() {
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
    const startsTest = previousEnd < this.#ctx.getTestStartWallTime()
    const endFrame = this.#lastFinalSnapshot
    if (
      startsTest &&
      isCompleteFrame(endFrame) &&
      this.#userCommandsSinceFinal === 0 &&
      !this.#endFrameCheckDisabled &&
      !sessionHasDocument(browser.capabilities, this.#capturer.currentContext)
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
      this.#capturer.currentContext,
      this.#ctx.matcherPolling() ? 'matcher-poll' : 'action'
    )
  }
}
