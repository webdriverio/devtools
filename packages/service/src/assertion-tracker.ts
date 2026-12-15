// Owns the expect matcher lifecycle for the WDIO worker: the matcher nesting
// depth and the pending-matcher state machine that turns an expect-webdriverio
// matcher call into a single trace row, and the rows of jest matchers on plain
// values. Pure CommandLog shaping lives in ./assert-capture.

import logger from '@wdio/logger'
import {
  capturedAssertToCommandLog,
  claimMatcherCall,
  errorMessage,
  runningMatcherCall,
  type CapturedAssert
} from '@wdio/devtools-core'
import {
  capturesTrace,
  observesPage,
  type ActionSnapshot,
  type CommandLog
} from '@wdio/devtools-shared'
import {
  captureExpectFailure,
  expectAssertionToCommandLog,
  failureMessageOf,
  isMatcherReadCommand,
  plainMatcherFailureToCommandLog,
  type ExpectAssertion
} from './assert-capture.js'
import { pushActionSnapshotAt } from './action-snapshot.js'
import { screenshotWithin } from './capture-calls.js'
import { isAppiumSession } from './mobile.js'
import type { SessionCapturer } from './session.js'
import type { ServiceOptions } from './types.js'

const log = logger('@wdio/devtools-service:assertion-tracker')

/** Live accessors into the owning service's state. The capturer is replaced in
 *  before() and the browser/test uid change per test, so each is read lazily. */
export interface AssertionTrackerContext {
  getCapturer: () => SessionCapturer
  getBrowser: () => WebdriverIO.Browser | undefined
  getTestUid: () => string | undefined
  getStepUid: () => string | undefined
  /** The row id of the `waitUntil` whose condition is running the current code, if any. */
  waitConditionId: () => number | undefined
  /** Whether the session the test's last action ran on was replaced since (a hook's `reloadSession`), so its page is gone. */
  sessionReplaced: () => boolean
  options: ServiceOptions
  actionSnapshots: ActionSnapshot[]
}

/** An expect that bypasses core's wrapper (imported from expect-webdriverio directly) runs in no matcher call; all of those share one window. */
const UNSCOPED_CALL = {}

/** The user matcher call the current code runs in, or the window every unwrapped expect shares. */
export function matcherCallKey(): object {
  return runningMatcherCall() ?? UNSCOPED_CALL
}

/** One user matcher call's open matcher: aliases (toBeChecked→toBeSelected) nest within it. */
interface MatcherWindow {
  depth: number
  /** Armed at the outermost beforeAssertion, cleared at its afterAssertion. It survives
   *  to test end only when the matcher hard-threw (element never resolved, so
   *  waitUntil rethrew and afterAssertion never fired) — then it's synthesized as
   *  a failing expect.<matcher> row instead of leaving a raw read. */
  pending?: PendingAssertion
}

interface PendingAssertion {
  matcherName: string
  expectedValue?: unknown
  testUid?: string
  stepUid?: string
  /** When the matcher began, before it resolved its element and polled. */
  startedAt: number
}

export class AssertionTracker {
  #ctx: AssertionTrackerContext

  /** Open matchers by user matcher call, so matchers that overlap in time each own their row. */
  #windows = new Map<object, MatcherWindow>()

  /** Messages of the failing matcher rows recorded for the current test: the error that ends it gets no second row when it is one of them. */
  #recordedFailures = new Set<string>()

  /** Failing plain-value rows by message, recorded without the page: the one whose error ends the test gets it then. */
  #awaitingPage = new Map<string, CommandLog>()
  /** Per wait, the rows its condition's `expect` calls wrote, by call site, which the next poll replaces. Kept per wait, so a wait nested in a condition does not reset its outer wait's. */
  #waitPolls = new Map<number, Map<string, CommandLog>>()

  constructor(ctx: AssertionTrackerContext) {
    this.#ctx = ctx
  }

  // Telemetry observes no page, so a matcher row (and its screenshot) would have no reader.
  #capturing(): boolean {
    return (
      this.#ctx.options.captureAssertions !== false &&
      observesPage(this.#ctx.options.mode)
    )
  }

  /** True while the running call's expect-webdriverio matcher is polling, so a capture taken now is one of its polls. */
  get matcherPolling(): boolean {
    return (this.#windows.get(matcherCallKey())?.depth ?? 0) > 0
  }

  /** Whether this tracker already wrote the failing row of `error`. */
  hasRecordedFailure(error: unknown): boolean {
    const message = failureMessageOf(error)
    return message !== undefined && this.#recordedFailures.has(message)
  }

  /** Clear per-test matcher state; called from the service's resetStack. */
  reset(): void {
    this.#windows.clear()
    this.#recordedFailures.clear()
    this.#awaitingPage.clear()
    this.#waitPolls.clear()
  }

  /**
   * The row of a jest matcher on a plain value (`expect(text).toMatch(/x/)`),
   * which fires none of expect-webdriverio's hooks, recorded when it settles.
   * It is written at once, so it keeps its place among the test's commands,
   * without a screenshot: a page capture issued from inside the spec's call
   * would itself become a command row. A failure gets its page at test end.
   */
  recordPlainMatcher(cmd: CapturedAssert): void {
    if (!this.#capturing()) {
      return
    }
    const entry = capturedAssertToCommandLog(cmd, this.#ctx.getTestUid())
    entry.stepUid = this.#ctx.getStepUid()
    if (this.#replacedWaitPoll(entry)) {
      return
    }
    const message = entry.error && failureMessageOf(entry.error)
    if (message) {
      this.#recordedFailures.add(message)
    }
    // A hookless expect-webdriverio matcher (given its own options) folds into the read its call made, as a hooked one does.
    const capturer = this.#ctx.getCapturer()
    const call = runningMatcherCall()
    if (
      call &&
      capturer.coalesceAssertionIntoLastRead(
        entry,
        isMatcherReadCommand,
        false,
        call,
        true
      )
    ) {
      return
    }
    capturer.captureExpectCommand(entry)
    if (message) {
      this.#awaitingPage.set(message, entry)
    }
  }

  /**
   * A `waitUntil` condition that throws is polled again, so each `expect` in it runs once per poll. Such a row nests
   * under the wait, and the next poll's row from the same call site replaces it. The wait's error reports a timeout,
   * so these rows are not failures awaiting the test's end. Returns true when the row was written here.
   */
  #replacedWaitPoll(entry: CommandLog): boolean {
    const waitId = this.#ctx.waitConditionId()
    if (waitId === undefined) {
      return false
    }
    const rows = this.#waitPolls.get(waitId) ?? new Map<string, CommandLog>()
    this.#waitPolls.set(waitId, rows)
    entry.parentId = waitId
    const signature = `${entry.command}@${entry.callSource ?? ''}`
    const capturer = this.#ctx.getCapturer()
    const previous = rows.get(signature)
    if (previous) {
      capturer.replaceExpectCommand(previous, entry)
    } else {
      capturer.captureExpectCommand(entry)
    }
    rows.set(signature, entry)
    return true
  }

  /**
   * expect-webdriverio fires this at the START of every matcher, before it polls
   * — so it fires even for a matcher that later hard-throws (element never
   * resolved), unlike afterAssertion. Arm the pending matcher here so test-end
   * can synthesize its expect row if afterAssertion never comes. Depth-counted:
   * aliases (toBeChecked→toBeSelected) fire this twice, so only the outermost
   * arms the row.
   */
  beforeAssertion(params: {
    matcherName: string
    expectedValue?: unknown
  }): void {
    // This matcher's row is this hook's, not the jest expect wrapper's.
    claimMatcherCall()
    if (!this.#capturing()) {
      return
    }
    const key = matcherCallKey()
    const window = this.#windows.get(key) ?? { depth: 0 }
    this.#windows.set(key, window)
    if (window.depth === 0) {
      window.pending = {
        matcherName: params.matcherName,
        expectedValue: params.expectedValue,
        testUid: this.#ctx.getTestUid(),
        stepUid: this.#ctx.getStepUid(),
        startedAt: Date.now()
      }
      // Reset before the matcher resolves its element (WDIO's $ is lazy, so it
      // resolves inside the matcher) — only an element resolved during this
      // assertion is attributed to it; a value matcher stays blank.
      this.#ctx.getCapturer().beginAssertionSelector()
    }
    window.depth++
  }

  /**
   * expect-webdriverio fires this after each matcher evaluates, with the matcher
   * name + pass/fail + expected value. The matcher's value-read (getText /
   * isExisting / …) was captured as a normal command; fold this assertion into
   * that read so one `expect.<matcher>` row remains — inheriting the read's real
   * callSource, screenshot, and timeline position. Deterministic and anchored to
   * this reliable hook, no stack-frame detection.
   */
  async afterAssertion(params: ExpectAssertion): Promise<void> {
    claimMatcherCall()
    if (!this.#capturing()) {
      return
    }
    // Inner matcher of a nested pair (toBeChecked→toBeSelected): the outer
    // afterAssertion owns the row.
    const closed = this.#closeWindow()
    if (!closed) {
      return
    }
    // Reached afterAssertion → the matcher resolved (pass or value-fail), so no
    // hard-throw synthesis is needed at test end.
    const startedAt = closed.pending?.startedAt
    const capturer = this.#ctx.getCapturer()
    const entry = expectAssertionToCommandLog(params, this.#ctx.getTestUid())
    entry.stepUid = this.#ctx.getStepUid()
    // The row spans the matcher from its start, its retries included.
    entry.startTime = startedAt ?? entry.startTime
    this.#noteFailure(entry)
    const call = runningMatcherCall()
    if (
      capturer.coalesceAssertionIntoLastRead(
        entry,
        isMatcherReadCommand,
        false,
        call
      )
    ) {
      return
    }
    // No matcher read to fold into (a value matcher like toBe(x), or the read
    // hard-threw): emit a fresh row with its own screenshot + trace snapshot.
    await this.#recordFreshRow(entry)
  }

  /** Closes a matcher another session's recorder owns, so this one writes no row for it. */
  discardAssertion(): void {
    if (this.#capturing()) {
      this.#closeWindow()
    }
  }

  /** Leaves one matcher of the running call; returns its window once the outermost matcher is left. */
  #closeWindow(): MatcherWindow | undefined {
    const key = matcherCallKey()
    const window = this.#windows.get(key) ?? { depth: 1 }
    window.depth--
    if (window.depth > 0) {
      return undefined
    }
    this.#windows.delete(key)
    return window
  }

  #noteFailure(entry: CommandLog): void {
    const message = entry.error && failureMessageOf(entry.error)
    if (message) {
      this.#recordedFailures.add(message)
    }
  }

  /** Records an assertion row of its own, with the screenshot and trace snapshot an action row gets, unless its session's page is gone. */
  async #recordFreshRow(entry: CommandLog, capturePage = true): Promise<void> {
    await this.#capturePage(entry, capturePage)
    this.#ctx.getCapturer().captureMatcherCommand(entry)
  }

  /** Gives a row the screenshot and trace snapshot an action row gets. */
  async #capturePage(entry: CommandLog, capturePage: boolean): Promise<void> {
    const browser = capturePage ? this.#ctx.getBrowser() : undefined
    if (browser && !isAppiumSession(browser)) {
      try {
        entry.screenshot = await screenshotWithin(
          browser,
          'assertion screenshot'
        )
      } catch (err) {
        // best-effort: a missing screenshot must not fail the assertion hook
        log.debug(`assertion screenshot skipped: ${errorMessage(err)}`)
      }
    }
    if (capturesTrace(this.#ctx.options.mode) && browser) {
      await pushActionSnapshotAt(
        browser,
        entry.command,
        entry.timestamp,
        this.#ctx.actionSnapshots
      )
    }
  }

  /** The page for the plain-value row whose failure ended the test, sent as a replacement of the row already written. */
  async #completeFailedRow(entry: CommandLog): Promise<void> {
    // Mocha runs afterEach hooks first: one that reloaded the session left a page this assertion never saw.
    if (this.#ctx.sessionReplaced()) {
      return
    }
    await this.#capturePage(entry, true)
    if (entry.screenshot !== undefined) {
      this.#ctx.getCapturer().sendReplaceCommand(entry.timestamp, entry)
    }
  }

  /** Route a test/step failure to assertion capture. A matcher that hard-threw
   *  (element never resolved) left its call's pending matcher armed because
   *  afterAssertion never fired — synthesize its failing expect row. A failed
   *  `expect` on a plain value fires no hook: the row the expect wrapper wrote
   *  gets its page, and one it did not see is made from the error. Any other
   *  failure just marks the last action with the error. */
  async handleOutcome(error: unknown, owner: boolean): Promise<void> {
    if (!this.#capturing()) {
      return
    }
    const pending = [...this.#windows.values()].flatMap(
      (window) => window.pending ?? []
    )
    this.#windows.clear()
    const message = failureMessageOf(error)
    const recorded =
      message !== undefined && this.#recordedFailures.has(message)
    if (recorded) {
      // The matcher that ended the test already has its failing row.
      const row = this.#awaitingPage.get(message)
      this.#awaitingPage.delete(message)
      if (row) {
        await this.#completeFailedRow(row)
      }
    }
    if (pending.length > 0) {
      for (const assertion of pending) {
        this.#finalizePendingAssertion(assertion, error)
      }
      return
    }
    if (recorded) {
      return
    }
    // The owner writes the failed row; a non-owner only settles its pending matchers above.
    if (!owner) {
      return
    }
    const plainMatcher = plainMatcherFailureToCommandLog(
      error,
      this.#ctx.getTestUid()
    )
    if (plainMatcher) {
      plainMatcher.stepUid = this.#ctx.getStepUid()
      // An expect on a plain value resolves no element: an element an earlier command resolved is not its target.
      this.#ctx.getCapturer().beginAssertionSelector()
      this.#noteFailure(plainMatcher)
      // Mocha runs afterEach hooks first: one that reloaded the session left a page this assertion never saw.
      await this.#recordFreshRow(plainMatcher, !this.#ctx.sessionReplaced())
      return
    }
    this.#captureExpectFailure(error)
  }

  /** Mark the failing action from a matcher error (afterStep for Cucumber,
   *  afterTest for Mocha route here). */
  #captureExpectFailure(error: unknown): void {
    captureExpectFailure(
      this.#ctx.getCapturer(),
      this.#ctx.getTestUid(),
      error,
      this.#ctx.options.captureAssertions !== false
    )
  }

  /** Synthesize the failing expect.<matcher> row for a hard-thrown matcher: fold
   *  it into the throwing read (relabel `getText`→`expect.toHaveText`, keeping
   *  the error) so the assertion renders consistently whether or not the element
   *  resolved; fall back to a fresh row when there is no read to fold. */
  #finalizePendingAssertion(pending: PendingAssertion, error: unknown): void {
    const message = errorMessage(error) || `${pending.matcherName} failed`
    const entry = expectAssertionToCommandLog(
      {
        matcherName: pending.matcherName,
        expectedValue: pending.expectedValue,
        result: { pass: false, message: () => message }
      },
      pending.testUid,
      true
    )
    entry.stepUid = pending.stepUid
    entry.startTime = pending.startedAt
    this.#noteFailure(entry)
    const capturer = this.#ctx.getCapturer()
    if (
      capturer.coalesceAssertionIntoLastRead(entry, isMatcherReadCommand, true)
    ) {
      return
    }
    capturer.captureMatcherCommand(entry)
  }
}
