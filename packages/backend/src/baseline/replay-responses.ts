import {
  headerValue,
  MASKED_VALUE,
  replayRequestKey,
  schemeOf,
  type NetworkRequest,
  type PreservedAttempt,
  type RecordedRequest,
  type ReplayResponse
} from '@wdio/devtools-shared'

/** The body is served decoded and whole, and over no proxy, so these would describe a different payload. */
const UNSERVABLE_HEADERS = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'proxy-authenticate',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
])

/** A redirect has no body of its own, but the page it leads to needs its hop. */
function isPageRedirect(row: DriverRow): boolean {
  const status = row.status ?? 0
  return (
    status >= 300 &&
    status < 400 &&
    loadsPage(row) &&
    // One whose address holds a masked value leads nowhere, so the server answers it.
    headerValue(row.responseHeaders, 'location')?.includes(MASKED_VALUE) ===
      false
  )
}

/** The browser gave the request up, as it does when the page is left: no answer the page ever saw. */
const ABORTED = /ERR_ABORTED|NS_BINDING_ABORTED|NS_ERROR_ABORT/

const SERVABLE_SCHEMES = new Set(['http', 'https'])

type DriverRow = NetworkRequest & { wallTime: number }

function servableHeaders(
  headers: Record<string, string> | undefined
): Record<string, string> {
  const entries = Object.entries(headers ?? {})
  // A header the Connection header names belongs to that connection too.
  const connectionScoped = entries
    .filter(([name]) => name.toLowerCase() === 'connection')
    .flatMap(([, value]) => value.split(','))
    .map((token) => token.trim().toLowerCase())
  return Object.fromEntries(
    entries
      .filter(([name, value]) => {
        const lower = name.toLowerCase()
        return (
          !UNSERVABLE_HEADERS.has(lower) &&
          !connectionScoped.includes(lower) &&
          !value.includes(MASKED_VALUE)
        )
      })
      .map(([name, value]) => [
        name,
        name.toLowerCase() === 'content-type' ? asUtf8(value) : value
      ])
  )
}

/** The kept body is text and is sent as UTF-8, whatever the server encoded it in. */
function asUtf8(contentType: string): string {
  const type = contentType.replace(/;\s*charset=[^;]*/i, '')
  return type !== contentType || /^\s*text\//i.test(type)
    ? `${type};charset=utf-8`
    : contentType
}

/** Whether a row loaded a page: one whose HTML was kept carries its navigation, and any carries its destination. */
function loadsPage(row: DriverRow): boolean {
  return (
    row.navigation !== undefined ||
    row.destination === 'document' ||
    row.destination === 'iframe'
  )
}

/** Whether the connection failed, which it can after the status arrived; a call the page itself dropped did not. */
const brokeOff = (row: DriverRow): boolean =>
  Boolean(row.error) && !ABORTED.test(row.error ?? '')

/** Statuses that carry no body, so a row recorded without one still has its whole response. */
const NO_CONTENT_STATUSES = new Set([204, 205, 304])

/** The body a replay serves: the kept one, or empty for a call's response that has no content. A page's own file
 *  (a 304 script) is not served, so it is never intercepted: Chrome would stall a page load waiting on it. */
function servedBody(row: DriverRow): string | undefined {
  if (row.responseBody !== undefined) {
    return row.responseBody
  }
  if (isPageRedirect(row)) {
    return ''
  }
  if (row.destination !== '') {
    return undefined
  }
  const length = headerValue(row.responseHeaders, 'content-length')
  return NO_CONTENT_STATUSES.has(row.status ?? 0) || length?.trim() === '0'
    ? ''
    : undefined
}

// The driver lists every request the browser made, so its rows number calls as an intercepting rerun does.
function isDriverRow(row: NetworkRequest): row is DriverRow {
  return row.wallTime !== undefined
}

// The rerun counts from its first test's start, so a suite's before-all hooks and setup still running are left out.
function firstTestStart(
  attempt: Pick<PreservedAttempt, 'window' | 'steps'>
): number {
  const starts = (attempt.steps ?? [])
    .map((step) => step.start)
    .filter((start): start is number => typeof start === 'number')
  return starts.length > 0 ? Math.min(...starts) : attempt.window.start
}

/** What a replayed rerun serves; occurrences count every driver row started from the first test's start, served or not. */
export function replayResponses(
  attempt: Pick<PreservedAttempt, 'networkRequests' | 'window' | 'steps'>
): ReplayResponse[] {
  const from = firstTestStart(attempt)
  const rows = attempt.networkRequests
    .filter(isDriverRow)
    .filter((row) => row.wallTime >= from)
    .filter((row) => SERVABLE_SCHEMES.has(schemeOf(row.url) ?? ''))
    .sort((a, b) => a.wallTime - b.wallTime)
  const seen = new Map<string, number>()
  return rows.flatMap((row) => {
    // As the responder counts them: without the fragment, which no request carries.
    const key = replayRequestKey(row.method, row.url)
    const occurrence = seen.get(key) ?? 0
    seen.set(key, occurrence + 1)
    const body = servedBody(row)
    if (body === undefined || !row.status || brokeOff(row)) {
      return []
    }
    return [
      {
        method: row.method,
        url: row.url,
        occurrence,
        status: row.status,
        ...(row.statusText === undefined ? {} : { statusText: row.statusText }),
        headers: servableHeaders(row.responseHeaders),
        body,
        ...(loadsPage(row) ? { pageLoad: true } : {}),
        ...(headerValue(row.responseHeaders, 'set-cookie')?.includes(
          MASKED_VALUE
        )
          ? { cookiesWithheld: true }
          : {})
      }
    ]
  })
}

/** A page the server answered with what a replay cannot give back: a file, a text it could not decode, too long a body. A frame's is often another site's, and changes nothing about the test. */
const isUnkeptPage = (row: DriverRow): boolean =>
  loadsPage(row) &&
  row.destination !== 'iframe' &&
  Boolean(row.status) &&
  servedBody(row) === undefined

/** What became of a call the recorded run got no whole answer to. */
function unansweredOrFailed(
  row: DriverRow
): Pick<RecordedRequest, 'unanswered' | 'failed'> {
  if (brokeOff(row)) {
    return { failed: true }
  }
  return row.status ? {} : { unanswered: true }
}

/** Every request the preserved run made, in start order: the ones before its first test are marked, since a replay
 *  counts calls from there; the page's guard knows them all, so a hook's own requests are not blocked. Page loads and
 *  fetch/XHR calls are marked by their destination, whether or not a body was kept. */
export function replayRequests(
  attempt: Pick<PreservedAttempt, 'networkRequests' | 'window' | 'steps'>
): RecordedRequest[] {
  const from = firstTestStart(attempt)
  return attempt.networkRequests
    .filter(isDriverRow)
    .filter((row) => SERVABLE_SCHEMES.has(schemeOf(row.url) ?? ''))
    .sort((a, b) => a.wallTime - b.wallTime)
    .map((row) => {
      const call = row.destination === ''
      return {
        method: row.method,
        url: row.url,
        ...(row.wallTime < from ? { beforeTest: true as const } : {}),
        ...(loadsPage(row) ? { pageLoad: true as const } : {}),
        ...(isUnkeptPage(row) ? { unkept: true as const } : {}),
        ...(call ? { call: true as const } : {}),
        ...(call ? unansweredOrFailed(row) : {})
      }
    })
}
