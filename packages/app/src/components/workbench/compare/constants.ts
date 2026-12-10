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

export const NETWORK_DIFFERENCE_LABEL: Record<NetworkDifference, string> = {
  order: 'order',
  status: 'status',
  body: 'body',
  missing: 'one run only'
}

export const NETWORK_DIFFERENCE_TITLE: Record<NetworkDifference, string> = {
  order: 'Finished at a different point among the commands',
  status: 'Different response status',
  body: 'Different response body',
  missing: 'Only one run made this request'
}

/** Marks a request a replayed rerun answered from the preserved run's recording (`NetworkRequest.replayed`). */
export const REPLAYED_REQUEST_LABEL = 'replayed'
export const REPLAYED_REQUEST_TITLE =
  "Answered from the baseline's recording; this request did not reach the server"

export function buildPopoutFeatures() {
  return `width=${POPOUT_WINDOW.width},height=${POPOUT_WINDOW.height},${POPOUT_WINDOW.features}`
}
