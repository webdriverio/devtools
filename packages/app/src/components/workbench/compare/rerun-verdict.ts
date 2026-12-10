import type {
  RerunOutcome,
  RerunOutcomes,
  TestStatus
} from '@wdio/devtools-shared'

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

/** What the reruns against a failed baseline say about its failure: a reading once both kinds have run, the rerun still to try when one has, undefined before either. The readings explain a failure, so a baseline that did not fail gets none; a strict replay that left the recording says where, for any baseline. */
export function rerunVerdict(
  outcomes: RerunOutcomes | undefined,
  baselineState: TestStatus | undefined,
  /** Whether Replay network follows this baseline's recorded order (`replaysInOrder`). */
  inOrder = false
): string | undefined {
  const divergence = outcomes?.replayed?.divergence
  if (divergence) {
    // In place of a pass or fail, for any baseline: past the divergence, the replay no longer stood for the recorded run.
    return `Left the recording when replayed strictly: ${divergence.message}. Its pass or fail is not a reading of this baseline.`
  }
  if (baselineState !== 'failed') {
    return undefined
  }
  const replayed = outcomes?.replayed?.status
  const live = outcomes?.live?.status
  const cause = inOrder
    ? 'the recorded data or its order caused it'
    : 'the recorded data caused it'
  const followed = outcomes?.replayed?.strict
    ? ' The strict replay followed the recording at every check.'
    : ''
  if (replayed && live) {
    return `${(inOrder ? ORDERED_READINGS : READINGS)[`${replayed}/${live}`]}${followed}`
  }
  if (replayed) {
    return `${CAPITALISED[replayed]} when replayed.${followed} Rerun live to see whether ${cause}.`
  }
  if (live) {
    return `${CAPITALISED[live]} live. Replay network to see whether ${cause}.`
  }
  return undefined
}
