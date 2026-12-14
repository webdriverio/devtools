import {
  replayFollowed,
  type ReplayReport,
  type RerunOutcome,
  type RerunOutcomes,
  type TestError,
  type TestStatus
} from '@wdio/devtools-shared'

import { failureValue } from './failure-value.js'

type Status = RerunOutcome['status']

const CAPITALISED: Record<Status, string> = {
  passed: 'Passed',
  failed: 'Failed'
}

/** The readings of a replayed and a live rerun of a failed test, keyed `replayed/live`. */
const READINGS: Record<`${Status}/${Status}`, string> = {
  'failed/passed':
    'Failed when replayed, passed live: the recorded data caused it.',
  'passed/failed':
    'Passed when replayed, failed live: it was not the recorded data.',
  'passed/passed': 'Passed when replayed and live: a timing race.',
  'failed/failed': 'Failed when replayed and live: the test or app is broken.'
}

/** The same readings where the replay also followed the recorded order (`recordOrder`), so it holds the order as well as the data. */
const ORDERED_READINGS: Record<`${Status}/${Status}`, string> = {
  'failed/passed':
    'Failed when replayed in order, passed live: the recorded data, or the order its page saw it in, caused it.',
  'passed/failed':
    'Passed when replayed in order, failed live: it was not the recorded data or their order.',
  'passed/passed':
    'Passed when replayed in order and live: a race the replay does not hold, such as one inside the browser.',
  'failed/failed': 'Failed when replayed and live: the test or app is broken.'
}

const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? '' : 's'}`

/** Where a replay first left its recording, in a clause: no intercept at all, the page check, events, commands, calls. */
function whereLeft(report: ReplayReport): string {
  const ordered = report.ordered
  if (report.notIntercepted) {
    return `its requests were not intercepted, so they reached the server (${report.notIntercepted})`
  }
  if (ordered?.divergence) {
    return ordered.divergence.message
  }
  if (ordered && ordered.skipped.length > 0) {
    return `it could not release ${plural(ordered.skipped.length, 'recorded event')} (first: ${ordered.skipped[0]})`
  }
  if (ordered && ordered.unreached.length > 0) {
    return `the test ended before ${plural(ordered.unreached.length, 'recorded command')} (first: ${ordered.unreached[0]})`
  }
  return `${plural(report.unserved.length, 'call')} to recorded URLs reached the server (first: ${report.unserved[0]})`
}

/** What a replay kept from the server that the recording never had, in a sentence after its fidelity; empty when none. */
function blockedNote(report: ReplayReport): string {
  const blocked = report.blocked ?? []
  if (blocked.length === 0) {
    return ''
  }
  const were = blocked.length === 1 ? 'was' : 'were'
  return ` ${plural(blocked.length, 'request')} the recording does not have ${were} blocked (first: ${blocked[0]}).`
}

/** Whether a replay followed its recording, from its own report: the first thing Compare says after one. A request it
 *  blocked was never in the recording, so a replay that blocked some still followed it, and says what it blocked. */
function replayFidelity(report: ReplayReport): string {
  if (!replayFollowed(report)) {
    return `Replay left the recording: ${whereLeft(report)}. Its pass or fail is not a reading of this baseline.`
  }
  const ordered = report.ordered
  if (ordered) {
    const checked = ordered.checked ? ', the page matched at every check' : ''
    return `Replay followed the recording: ${plural(ordered.released, 'recorded event')} released in order${checked}.${blockedNote(report)}`
  }
  return `Replay followed the recording: ${plural(report.served, 'recorded response')} served.${blockedNote(report)}`
}

/** What the reruns against a failed baseline say about its failure: a reading once both kinds have run, the rerun still to try when one has, undefined before either. The readings explain a failure, so a baseline that did not fail gets none. A replay that reported how far it followed its recording leads with that, for any baseline, and one that left it gets no reading. */
export function rerunVerdict(
  outcomes: RerunOutcomes | undefined,
  baselineState: TestStatus | undefined,
  /** Whether Replay network follows this baseline's recorded order (`replaysInOrder`). */
  inOrder = false,
  /** The baseline's own error, to tell a live failure on other data from the same failure. */
  baselineError?: TestError
): string | undefined {
  const report = outcomes?.replayed?.report
  if (report && !replayFollowed(report)) {
    return replayFidelity(report)
  }
  const fidelity = report ? `${replayFidelity(report)} ` : ''
  const reading = readReruns(outcomes, baselineState, inOrder, baselineError)
  return fidelity || reading ? `${fidelity}${reading ?? ''}`.trim() : undefined
}

function readReruns(
  outcomes: RerunOutcomes | undefined,
  baselineState: TestStatus | undefined,
  inOrder: boolean,
  baselineError: TestError | undefined
): string | undefined {
  if (baselineState !== 'failed') {
    return undefined
  }
  const replayed = outcomes?.replayed?.status
  const live = outcomes?.live?.status
  const cause = inOrder
    ? 'the recorded data or its order caused it'
    : 'the recorded data caused it'
  if (replayed && live) {
    const otherData =
      replayed === 'failed' && live === 'failed'
        ? otherReceived(baselineError, outcomes?.live)
        : undefined
    return otherData
      ? `Failed when replayed and live, but on different values: live received "${otherData.live}" where the baseline received "${otherData.baseline}". If the server sends different data each run, more live reruns tell a data flake from a broken test or app.`
      : (inOrder ? ORDERED_READINGS : READINGS)[`${replayed}/${live}`]
  }
  if (replayed) {
    return `${CAPITALISED[replayed]} when replayed. Rerun live to see whether ${cause}.`
  }
  if (live) {
    return `${CAPITALISED[live]} live. Replay network to see whether ${cause}.`
  }
  return undefined
}

/** The values the baseline and a failed live rerun received, when both are known and differ. */
function otherReceived(
  baselineError: TestError | undefined,
  live: RerunOutcome | undefined
): { baseline: string; live: string } | undefined {
  const baseline = failureValue(baselineError)
  const received = failureValue(
    live?.message ? { message: live.message } : undefined
  )
  return baseline && received && baseline !== received
    ? { baseline, live: received }
    : undefined
}
