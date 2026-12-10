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

/** What the reruns against a failed baseline say about its failure: a reading once both kinds have run, the rerun still to try when one has, undefined before either. The readings explain a failure, so a baseline that did not fail gets none. */
export function rerunVerdict(
  outcomes: RerunOutcomes | undefined,
  baselineState: TestStatus | undefined
): string | undefined {
  if (baselineState !== 'failed') {
    return undefined
  }
  const replayed = outcomes?.replayed?.status
  const live = outcomes?.live?.status
  if (replayed && live) {
    return READINGS[`${replayed}/${live}`]
  }
  if (replayed) {
    return `${CAPITALISED[replayed]} when replayed. Rerun live to see whether the recorded data caused it.`
  }
  if (live) {
    return `${CAPITALISED[live]} live. Replay network to see whether the recorded data caused it.`
  }
  return undefined
}
