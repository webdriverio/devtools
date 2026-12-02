import {
  MASKED_VALUE,
  schemeOf,
  type NetworkRequest,
  type PreservedAttempt,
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

const SERVABLE_SCHEMES = new Set(['http', 'https'])

type DriverRow = NetworkRequest & { wallTime: number }

function servableHeaders(
  headers: Record<string, string> | undefined
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers ?? {}).filter(
      ([name, value]) =>
        !UNSERVABLE_HEADERS.has(name.toLowerCase()) &&
        !value.includes(MASKED_VALUE)
    )
  )
}

// The driver lists every request the browser made, so its rows number calls as an intercepting rerun does.
function isDriverRow(row: NetworkRequest): row is DriverRow {
  return row.wallTime !== undefined
}

/** What a replayed rerun serves; occurrences count every driver row in the preserved window, served or not. */
export function replayResponses(
  attempt: Pick<PreservedAttempt, 'networkRequests'>
): ReplayResponse[] {
  const rows = attempt.networkRequests
    .filter(isDriverRow)
    .filter((row) => SERVABLE_SCHEMES.has(schemeOf(row.url) ?? ''))
    .sort((a, b) => a.wallTime - b.wallTime)
  const seen = new Map<string, number>()
  return rows.flatMap((row) => {
    const key = `${row.method} ${row.url}`
    const occurrence = seen.get(key) ?? 0
    seen.set(key, occurrence + 1)
    if (row.responseBody === undefined || !row.status) {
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
        body: row.responseBody
      }
    ]
  })
}
