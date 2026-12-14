import { networkRequestWindow } from '@wdio/devtools-shared'

import type {
  AnswerOrderChange,
  CompareSide,
  NetworkComparison
} from './types.js'

/** Rows typed fetch or XHR; page loads, scripts and images race on every load and would bury the race that matters. A
 *  row counts as answered only with a response status: a Resource Timing row of an aborted call carries an end and no
 *  error, only no status. */
const ANSWERED_TO_PAGE_CODE = new Set(['fetch', 'xhr'])

/** Other requests a title names before it counts the rest. */
const MAX_NAMED = 3

/** Two page rows whose epoch and `performance.now()` starts agree within this came from one document, so one clock. */
const SAME_DOCUMENT_MS = 2

/**
 * When a call was answered. Driver rows of one run share their capture's clock (`startTime`/`endTime`), though their
 * `wallTime` can be one coarse value for several requests; page rows share a clock only within their document. Across
 * clocks only the epoch, in whole milliseconds, compares.
 */
interface Answer {
  end: number
  epochEnd: number
  /** Undefined for a driver row; for a page row, its document's clock as epoch start minus `performance.now()` start. */
  documentClock?: number
}

function answeredAt(
  comparison: NetworkComparison,
  side: CompareSide
): Answer | undefined {
  const request = comparison[side]?.request
  if (
    !request ||
    !ANSWERED_TO_PAGE_CODE.has(request.type ?? '') ||
    request.endTime === undefined ||
    request.error ||
    !(request.status && request.status > 0)
  ) {
    return undefined
  }
  const window = networkRequestWindow(request)
  return {
    end: request.endTime,
    epochEnd: window.end,
    ...(request.wallTime === undefined
      ? { documentClock: request.timestamp - request.startTime }
      : {})
  }
}

function shareClock(a: Answer, b: Answer): boolean {
  if (a.documentClock === undefined || b.documentClock === undefined) {
    return a.documentClock === b.documentClock
  }
  return Math.abs(a.documentClock - b.documentClock) < SAME_DOCUMENT_MS
}

// Two answers within a millisecond keep their order on a shared clock; the epoch has only whole milliseconds.
function compareAnswers(a: Answer, b: Answer): number {
  return shareClock(a, b) ? a.end - b.end : a.epochEnd - b.epochEnd
}

function labelOf(comparison: NetworkComparison): string {
  return comparison.occurrence > 0
    ? `${comparison.key} (call ${comparison.occurrence + 1})`
    : comparison.key
}

/** Calls answered in both runs; another site's calls race the page's own with unrelated latency, unless one holds the failure value. */
function answeredCalls(comparisons: readonly NetworkComparison[]) {
  return comparisons.flatMap((comparison) => {
    const baseline = answeredAt(comparison, 'baseline')
    const latest = answeredAt(comparison, 'latest')
    const offSite = comparison.thirdParty && !comparison.carriesFailureValue
    return baseline === undefined || latest === undefined || offSite
      ? []
      : [{ comparison, baseline, latest }]
  })
}

/** The flips of one call: the first few, named in its title, and how many there were. */
export interface AnswerOrderFlips {
  examples: AnswerOrderChange[]
  total: number
}

/**
 * For each fetch or XHR answered in both runs, the others it was answered on the other side of in the latest run than in
 * the baseline: the first few named, the rest counted. Answer times are only ever compared within a run
 * (`compareAnswers`); a tie counts as no change.
 */
export function answerOrderChanges(
  comparisons: readonly NetworkComparison[]
): Map<NetworkComparison, AnswerOrderFlips> {
  const calls = answeredCalls(comparisons)
  const flips = new Map<NetworkComparison, AnswerOrderFlips>()
  for (const own of calls) {
    for (const other of calls) {
      const inBaseline = compareAnswers(own.baseline, other.baseline)
      const inLatest = compareAnswers(own.latest, other.latest)
      if (own === other || inBaseline === 0 || inLatest === 0) {
        continue
      }
      const firstInBaseline = inBaseline < 0
      if (firstInBaseline !== inLatest < 0) {
        const entry = flips.get(own.comparison) ?? { examples: [], total: 0 }
        if (entry.examples.length < MAX_NAMED) {
          entry.examples.push({
            other: labelOf(other.comparison),
            firstInBaseline
          })
        }
        entry.total++
        flips.set(own.comparison, entry)
      }
    }
  }
  return flips
}

/** Each answered call's place among the run's fetch and XHR answers, 1 for the first, per run. */
export function answerRanks(
  comparisons: readonly NetworkComparison[]
): Map<NetworkComparison, Record<CompareSide, number>> {
  const calls = answeredCalls(comparisons)
  const rankOn = (side: CompareSide) =>
    new Map(
      [...calls]
        .sort((a, b) => compareAnswers(a[side], b[side]))
        .map((call, index) => [call.comparison, index + 1])
    )
  const baseline = rankOn('baseline')
  const latest = rankOn('latest')
  return new Map(
    calls.map(({ comparison }) => [
      comparison,
      {
        baseline: baseline.get(comparison) ?? 0,
        latest: latest.get(comparison) ?? 0
      }
    ])
  )
}

/** 1st, 2nd, 3rd, 4th, 11th, 21st. */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13
  const suffix = teen ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')
  return `${n}${suffix}`
}

/** The marker's title: which requests it swapped places with, and how; a replayed rerun answers in the order the page asked. */
export function answerOrderTitle(
  flips: AnswerOrderFlips,
  latestReplayed = false
): string {
  const named = flips.examples.map(({ other, firstInBaseline }) =>
    firstInBaseline
      ? `Answered before ${other} in the baseline, after it in the latest run`
      : `Answered after ${other} in the baseline, before it in the latest run`
  )
  const more = flips.total - named.length
  const lines = more > 0 ? [...named, `and ${more} more`] : named
  const replayed = latestReplayed
    ? [
        'The latest run was replayed: it was answered in the order the page asked'
      ]
    : []
  return [...lines, ...replayed].join('; ')
}
