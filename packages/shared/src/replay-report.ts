import { isReplayDivergence, type ReplayDivergence } from './order-events.js'

/**
 * What a replayed rerun tells the dashboard at each test's end (`WS_SCOPE.replayReport`): how far it followed the
 * recording. Compare reads a replay's pass or fail as a reading of the baseline only when it followed it.
 */
export interface ReplayReport {
  /** Calls to recorded URLs answered with their recorded response. */
  served: number
  /** Calls to recorded URLs the recording had no response for (a call more than it made): they reached the server. */
  unserved: string[]
  /** In a replay of a run that recorded its order. */
  ordered?: OrderedReplayReport
  /** Requests the recording does not have, kept from the server. */
  blocked?: string[]
}

export interface OrderedReplayReport {
  /** Recorded events released in their recorded order. */
  released: number
  /** Recorded events the replay could not release, described ("answer GET http://…/user"). */
  skipped: string[]
  /** Whether the page was compared with the recording's at each step (the recording says what its pages looked like). */
  checked: boolean
  /** The first place the page differed from the recording's. */
  divergence?: ReplayDivergence
}

/** Whether a replay followed its recording: every call answered from it, every recorded event released, the page as
 *  the recording's at every check, and nothing kept from the server. */
export function replayFollowed(report: ReplayReport): boolean {
  return (
    report.unserved.length === 0 &&
    (report.blocked ?? []).length === 0 &&
    (report.ordered === undefined ||
      (report.ordered.skipped.length === 0 &&
        report.ordered.divergence === undefined))
  )
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

function isOrderedReplayReport(value: unknown): value is OrderedReplayReport {
  const candidate = value as Partial<OrderedReplayReport> | null
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    Number.isInteger(candidate.released) &&
    isStrings(candidate.skipped) &&
    typeof candidate.checked === 'boolean' &&
    (candidate.divergence === undefined ||
      isReplayDivergence(candidate.divergence))
  )
}

/** Whether a worker's message is a `ReplayReport`: it crosses the socket untyped, so it is checked, not cast. */
export function isReplayReport(value: unknown): value is ReplayReport {
  const candidate = value as Partial<ReplayReport> | null
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    Number.isInteger(candidate.served) &&
    isStrings(candidate.unserved) &&
    (candidate.ordered === undefined ||
      isOrderedReplayReport(candidate.ordered)) &&
    (candidate.blocked === undefined || isStrings(candidate.blocked))
  )
}
