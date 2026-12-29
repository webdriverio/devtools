import { isReplayDivergence, type ReplayDivergence } from './order-events.js'

/**
 * What a replayed rerun tells the dashboard at each test's end (`WS_SCOPE.replayReport`): how far it followed the
 * recording. Compare reads a replay's pass or fail as a reading of the baseline only when it followed it.
 */
export interface ReplayReport {
  /** Calls to recorded URLs answered with their recorded response. */
  served: number
  /** Calls to recorded URLs that reached the server instead: the recording has no response for them (a call more than
   *  it made), or the browser refused the recorded one. */
  unserved: string[]
  /** Why the test's requests were not intercepted at all, so they reached the server (a session without WebDriver BiDi,
   *  an intercept the browser refused). */
  notIntercepted?: string
  /** In a replay of a run that recorded its order. */
  ordered?: OrderedReplayReport
  /** Requests the recording does not have, kept from the server (refused in the page or failed at the intercept), as
   *  "METHOD url". A replay that blocked some still followed its recording. */
  blocked?: string[]
  /** Served responses whose cookies the recording masked, as "METHOD url": the browser did not get those cookies, so a
   *  page the server answers sees no session. */
  withoutCookies?: string[]
}

export interface OrderedReplayReport {
  /** Recorded events released in their recorded order. */
  released: number
  /** Recorded events the replay could not release, described ("answer GET http://…/user"). */
  skipped: string[]
  /** Recorded test commands the test ended before reaching, so what the recording's page saw around them never was. */
  unreached: string[]
  /** Whether the page was compared with the recording's at each step (the recording says what its pages looked like). */
  checked: boolean
  /** The first place the page differed from the recording's. */
  divergence?: ReplayDivergence
}

/** Whether a replay followed its recording: every request intercepted and every call answered from it, every recorded
 *  event released and command reached, and the page as the recording's at every check. A request it blocked was never
 *  in the recording, so it does not count against it. */
export function replayFollowed(report: ReplayReport): boolean {
  const ordered = report.ordered
  return (
    report.notIntercepted === undefined &&
    report.unserved.length === 0 &&
    (ordered === undefined ||
      (ordered.skipped.length === 0 &&
        ordered.unreached.length === 0 &&
        ordered.divergence === undefined))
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
    isStrings(candidate.unreached) &&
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
    (candidate.notIntercepted === undefined ||
      typeof candidate.notIntercepted === 'string') &&
    (candidate.ordered === undefined ||
      isOrderedReplayReport(candidate.ordered)) &&
    (candidate.blocked === undefined || isStrings(candidate.blocked)) &&
    (candidate.withoutCookies === undefined ||
      isStrings(candidate.withoutCookies))
  )
}
