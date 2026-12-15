// Where an ordered replay meets a framework's command hook: the part every adapter shares.

import { type PageSeq, WS_SCOPE } from '@wdio/devtools-shared'

import {
  isReplaying,
  orderedReplay,
  takeReplayReport
} from './network-replay.js'
import { recordsOrder } from './order-recording.js'

/** Commands that run the test's own script in the page, which may wait on a request no later command can release. */
export const PAGE_SCRIPT_COMMANDS: ReadonlySet<string> = new Set([
  'execute',
  'executeAsync',
  'executeScript',
  'executeAsyncScript'
])

/** Whether a command waits on the page: `true` always, `'when-recorded'` only when its recording noted where it
 *  returned (a lookup that may or may not have waited), `false` never. */
export type CommandWaits = boolean | 'when-recorded'

/**
 * Before a test command, in an ordered replay: releases what the recording's page saw before the command, and for a
 * command that waits on the page (`waits`), what it saw while the command ran. A test script's own requests are then
 * answered at once, until `afterOrderedCommand`. Resolves at once outside an ordered replay.
 */
export async function beforeOrderedCommand(
  command: string,
  waits: CommandWaits = false,
  /** Called once the command's own place is reached; see `OrderedReplay.beforeCommand`. */
  onPlaced?: () => Promise<void>
): Promise<void> {
  const ordered = orderedReplay()
  if (!ordered) {
    return
  }
  // A script the adapter saw no end of (`afterOrderedCommand`) ends when the next command starts.
  ordered.passThrough(false)
  await (onPlaced
    ? ordered.beforeCommand(command, onPlaced)
    : ordered.beforeCommand(command))
  if (
    waits === true ||
    (waits === 'when-recorded' && ordered.recordedWhereItReturned())
  ) {
    await ordered.whileWaiting()
  }
  if (PAGE_SCRIPT_COMMANDS.has(command)) {
    ordered.passThrough(true)
  }
}

/** Where a command was placed in the page's order, and when. */
export interface CommandPlace {
  /** The page's mark, when the run records order. */
  pageSeq?: PageSeq
  /** When the place was taken: the command's row starts here, so the events placed before it end before its row in
   *  the recorded run and the replay alike. Before what a wait releases while it runs, which comes after its start. */
  placedAt: number
}

/**
 * A test command's place in the page's order, just before it runs: in an ordered replay the recorded events before it
 * are released first; then, recording, the page's mark is read, so a replayed run's marks follow the same order. A
 * command that waits on the page (`waits`) then gets what the recording's page saw while it ran.
 */
export async function placeCommand(
  command: string,
  waits: CommandWaits,
  readMark: () => Promise<PageSeq | undefined>
): Promise<CommandPlace> {
  let place: CommandPlace | undefined
  const atPlace = async () => {
    const pageSeq = recordsOrder() ? await readMark() : undefined
    place = { pageSeq, placedAt: Date.now() }
  }
  // Placed between the events before the command and what came after its place, such as what preceded its input.
  await beforeOrderedCommand(command, waits, atPlace)
  if (!place) {
    // No ordered replay, or a command its recording did not place.
    await atPlace()
  }
  return place!
}

/** A test script the recording places nowhere starts: its page's requests are answered at once until it ends. */
export function beginPageScript(): void {
  orderedReplay()?.passThrough(true)
}

/**
 * Before input the recording places nowhere (a Selenium action sequence): releases what the page saw up to the input
 * it causes (`OrderedReplay.beforeUnplacedInput`). Resolves at once outside an ordered replay.
 */
export async function beforeUnplacedInput(): Promise<void> {
  await orderedReplay()?.beforeUnplacedInput()
}

/** After a test command: a test script's page requests wait for their turn again. */
export function afterOrderedCommand(command: string): void {
  if (PAGE_SCRIPT_COMMANDS.has(command)) {
    orderedReplay()?.passThrough(false)
  }
}

/**
 * At a replayed test's end, before the test's outcome is sent: whatever the ordered replay still holds is answered, so
 * nothing waits on a turn that will not come, and the page is drained (`drain`) so the requests it refused since the last
 * drain count for this test. The dashboard is then told how far the test followed its recording by
 * `sendReplayReport`. Nothing outside a replay.
 * shortcut: a request the page refuses after that drain (a timer's, a delayed retry's) reaches the replay with the next
 * drain, so it is listed under a later test or under none. A page can start one at any time, and a drain repeated while
 * refusals keep coming would wait only one drain longer, so catching it needs a fixed wait on every replayed test.
 */
export async function endReplayedTest(
  capturer: { sendUpstream(event: string, data: unknown): void } | undefined,
  drain?: () => Promise<unknown>
): Promise<void> {
  await drainReplayedTest(drain)
  await sendReplayReport(capturer)
}

/** The drain half of `endReplayedTest`: takes no report, so several sessions of one test can each drain before it is taken. */
export async function drainReplayedTest(
  drain?: () => Promise<unknown>
): Promise<void> {
  const ordered = orderedReplay()
  ordered?.passThrough(false)
  // Answered before the drain, so a request an answer's handler makes is refused before the page is read.
  await ordered?.releaseHeld()
  if (drain && (await isReplaying())) {
    await drain()
  }
}

/** Takes the replay's report, which is process-wide and reset on read: send it once per test, after every drain. */
export async function sendReplayReport(
  capturer: { sendUpstream(event: string, data: unknown): void } | undefined
): Promise<void> {
  const report = await takeReplayReport()
  if (report && capturer) {
    capturer.sendUpstream(WS_SCOPE.replayReport, report)
  }
}
