// HTTP contract for the page-side collector bundle.
//
// The collector (`@wdio/devtools-script`) is the runtime an adapter injects
// into the page to capture DOM mutations. Adapters used to locate it on disk,
// which only works inside a monorepo checkout — a published install has no
// `packages/script/dist/script.js` to walk up to, so DOM replay silently went
// missing while every other capability kept working.
//
// The backend already depends on the collector's package and is the one thing
// every adapter is connected to, so it serves the bundle instead. That makes
// the version matched by construction rather than pinned in each language, and
// a new adapter needs an HTTP GET rather than its own copy of the file.

/** Endpoint the backend serves the page-side collector source from. */
export const COLLECTOR_API = {
  get: '/api/collector'
} as const

/** `Content-Type` the collector is served with. It is JavaScript source that a
 *  caller injects into the page, never a module the browser loads itself. */
export const COLLECTOR_CONTENT_TYPE = 'application/javascript; charset=utf-8'

/** What a drain of the collector's `getTraceData()` returns, as untrusted page data: every field is narrowed where it is read. */
export interface CollectorDrainPayload {
  mutations?: unknown
  traceLogs?: unknown
  consoleLogs?: unknown
  networkRequests?: unknown
  metadata?: unknown
  pageResources?: unknown
  resourceReReads?: unknown
  pendingResources?: unknown
  /** Trace items the collector still holds because this reply reached `TRACE_DRAIN_MAX_BYTES`. */
  pendingTraceData?: unknown
  /** With `recordOrder`: `OrderEvent`s since the last drain. */
  orderEvents?: unknown
  /** In a replay: the fetch and XHR requests the page's guard refused since the last drain (`METHOD url`). */
  replayBlocked?: unknown
}

/** UTF-8 bytes of trace data one drain returns, page resources aside; the rest waits for the next drain. Appium's Web Inspector drops a reply over 20 MB, and an older XCUITest driver exits with it (appium/appium-xcuitest-driver#3171). */
export const TRACE_DRAIN_MAX_BYTES = 6 * 1024 * 1024

/** UTF-8 bytes one trace item may have before it is shrunk: a network row loses its large bodies, a console entry its arguments, a string is cut. A DOM change is never shrunk; one over `TRACE_DRAIN_MAX_BYTES` goes in a drain of its own. */
export const TRACE_ITEM_MAX_BYTES = 16 * 1024 * 1024

/** Further drains an adapter makes while the collector reports held trace data, so a capped reply reaches the run before the page goes. */
export const MAX_TRACE_DRAIN_ROUNDS = 16

/** How many trace items a drain reports still held; anything but a positive count means none. */
export function heldTraceItems(payload: unknown): number {
  if (typeof payload !== 'object' || payload === null) {
    return 0
  }
  const held = (payload as CollectorDrainPayload).pendingTraceData
  return typeof held === 'number' && Number.isInteger(held) && held > 0
    ? held
    : 0
}

/** A follow-up drain folded into the replies before it: lists are joined in order, any other field is the latest reply's. */
export function mergeDrainPayloads(
  earlier: Record<string, unknown>,
  later: Record<string, unknown>
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...earlier }
  for (const [key, value] of Object.entries(later)) {
    const before = merged[key]
    merged[key] =
      Array.isArray(before) && Array.isArray(value)
        ? [...before, ...value]
        : value
  }
  return merged
}
