import type { NetworkDifference } from './types.js'

export const POPOUT_QUERY = {
  viewKey: 'view',
  viewValue: 'compare',
  uidKey: 'uid'
} as const

const POPOUT_WINDOW = {
  width: 1400,
  height: 900,
  features: 'resizable=yes,scrollbars=yes'
} as const

/** Start gap within which a driver row and the page's row for one fetch/XHR are the same request. */
export const DUPLICATE_REQUEST_TOLERANCE_MS = 1000

/** Resolves a relative page URL so origin-less and absolute URLs share a path. */
export const ORIGINLESS_BASE = 'http://origin.invalid'

/** A cell's answer rank: its place among that run's fetch and XHR answers. */
export const ANSWER_RANK_TITLE =
  "This request's place among the fetch and XHR answers of this run"

export const NETWORK_DIFFERENCE_LABEL: Record<NetworkDifference, string> = {
  order: 'order',
  answerOrder: 'answer order',
  status: 'status',
  body: 'body',
  missing: 'one run only'
}

export const NETWORK_DIFFERENCE_TITLE: Record<NetworkDifference, string> = {
  order: 'Finished at a different point among the commands',
  answerOrder:
    'Answered before another fetch or XHR in one run and after it in the other',
  status: 'Different response status',
  body: 'Different response body',
  missing: 'Only one run made this request'
}

/** Lines of one response body the Compare row shows; the rest is counted. */
export const MAX_BODY_LINES = 400

/** Characters of one body line shown, so a minified script stays readable to scroll. */
export const MAX_LINE_CHARS = 2000

/** Characters of the failure value the row's marker names; the bodies show it whole. */
export const MAX_MARKER_VALUE_CHARS = 40

/** Marks a request a replayed rerun answered from the preserved run's recording (`NetworkRequest.replayed`). */
export const REPLAYED_REQUEST_LABEL = 'replayed'
export const REPLAYED_REQUEST_TITLE =
  "Answered from the baseline's recording; this request did not reach the server"

export function buildPopoutFeatures() {
  return `width=${POPOUT_WINDOW.width},height=${POPOUT_WINDOW.height},${POPOUT_WINDOW.features}`
}

/** Replay network's title, and its title when the baseline replays in its recorded order (`replaysInOrder`). */
export const REPLAY_TITLE =
  "Rerun this test with this baseline's recorded network responses, so a difference cannot come from them"
export const ORDERED_REPLAY_TITLE =
  "Rerun this test with this baseline's recorded network responses, released with its timers in the order its page saw them, so neither the data nor their order can differ"
/** Whether Compare offers Replay strict. Off while the strict checks ship in the replay engine only. */
export const STRICT_REPLAY_IN_UI = false
export const STRICT_REPLAY_TITLE =
  'Replay this baseline in its recorded order and check every step against it: what the page looked like before each event and command, and what it did between them. Stops checking at the first difference and shows where'
