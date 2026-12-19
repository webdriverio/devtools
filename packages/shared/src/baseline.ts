import type { ReplayOrder } from './order-events.js'
import type { RecordedRequest } from './replay-guard.js'
import type { PreservedAttempt } from './types.js'

export const BASELINE_API = {
  preserve: '/api/baseline/preserve',
  clear: '/api/baseline/clear',
  get: '/api/baseline/:testUid',
  /** The recorded responses a replayed rerun of the preserved test serves. */
  responses: '/api/baseline/:testUid/responses'
} as const

/** How long a replayed rerun waits for `BASELINE_API.responses` before running against the server. */
export const BASELINE_RESPONSES_TIMEOUT_MS = 5000

/** `BASELINE_API.responses` for one preserved test. */
export function baselineResponsesPath(testUid: string): string {
  return BASELINE_API.responses.replace(':testUid', encodeURIComponent(testUid))
}

export const BASELINE_WS_SCOPE = {
  saved: 'baseline:saved',
  cleared: 'baseline:cleared'
} as const

export type BaselineWsScope =
  (typeof BASELINE_WS_SCOPE)[keyof typeof BASELINE_WS_SCOPE]

// ─── HTTP request/response contracts ────────────────────────────────────────

/** POST /api/baseline/preserve body. */
export interface BaselinePreserveRequest {
  testUid: string
  scope: 'test' | 'suite'
  /** The session to capture, in a run whose frames carry one (`SocketMessage.sessionId`); omitted, the untagged frames. */
  sessionId?: string
}

/** Why a preserved run cannot be replayed in this browser. */
export const NOTHING_TO_REPLAY =
  "This preserved run recorded nothing this browser can replay. Replay serves the responses the run recorded over WebDriver BiDi: the page's own fetch and XHR calls, and in Firefox its page loads too. In Chrome and Edge page loads always reach the server, since ChromeDriver cannot answer a page load held while a click or other WebDriver command waits for it."

/** The status a run request is refused with when its baseline recorded nothing this browser can replay; a caller may rerun live instead. */
export const NOTHING_TO_REPLAY_STATUS = 422

/** 200 response from /api/baseline/preserve. */
export interface BaselinePreserveResponse {
  ok: true
  attempt: PreservedAttempt
}

/** POST /api/baseline/clear body. */
export interface BaselineClearRequest {
  testUid: string
}

/** 200 response from /api/baseline/clear. */
export interface BaselineClearResponse {
  ok: true
  removed: boolean
}

/** URL params for GET /api/baseline/:testUid. */
export interface BaselineGetParams {
  testUid: string
}

/** Querystring for GET /api/baseline/:testUid. */
export interface BaselineGetQuery {
  scope?: 'test' | 'suite'
}

/** Response from GET /api/baseline/:testUid. */
export interface BaselineGetResponse {
  baseline: PreservedAttempt | undefined
  latest: PreservedAttempt | undefined
}

/** A recorded response a replayed rerun serves to the request with the same method, URL and occurrence. */
export interface ReplayResponse {
  method: string
  /** Absolute, as the browser reported it. */
  url: string
  /** Which request to this method and URL it answered, 0-based in start order from the preserved test's start. */
  occurrence: number
  status: number
  statusText?: string
  /** Without encoding, length, hop-by-hop, proxy or connection-scoped headers, and without any value the capture redacted. */
  headers: Record<string, string>
  body: string
  /** A page load or form submit's response (its row carries a navigation), which a ChromeDriver session never holds. */
  pageLoad?: boolean
}

// ChromeDriver and EdgeDriver run a BiDi command only once a running classic one returns, and a click that loads a page waits for it.
const CHROME_DRIVER_BROWSERS = new Set([
  'chrome',
  'chromium',
  'chrome-headless-shell',
  'msedge',
  'microsoftedge',
  'microsoft edge'
])

/** Whether a replayed rerun may hold this session's page loads: never under ChromeDriver or EdgeDriver, where one held during a click could not be answered. */
export function replaysPageLoads(capabilities: unknown): boolean {
  const name = (capabilities as { browserName?: unknown } | null | undefined)
    ?.browserName
  return !CHROME_DRIVER_BROWSERS.has(String(name ?? '').toLowerCase())
}

/** 200 response from GET /api/baseline/:testUid/responses. */
export interface BaselineResponsesResponse {
  testUid: string
  responses: ReplayResponse[]
  /** With `recordOrder`: the order the rerun releases answers, timers and inputs in. Absent when the run recorded none. */
  order?: ReplayOrder
  /** Every request the preserved run made, served or not, in start order: a replay blocks a fetch or XHR it lacks.
   *  Absent from a backend that predates it; the responses then stand for it. */
  requests?: RecordedRequest[]
}

/** 4xx response shape from any baseline endpoint. */
export interface BaselineErrorResponse {
  error: string
}

// ─── WebSocket broadcast payloads ───────────────────────────────────────────

/** Payload broadcast under BASELINE_WS_SCOPE.saved. */
export interface BaselineSavedWsPayload {
  testUid: string
  attempt: PreservedAttempt
}

/** Payload broadcast under BASELINE_WS_SCOPE.cleared. */
export interface BaselineClearedWsPayload {
  testUid: string
}
