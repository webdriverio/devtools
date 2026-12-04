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
  const entries = Object.entries(headers ?? {})
  // A header the Connection header names belongs to that connection too.
  const connectionScoped = entries
    .filter(([name]) => name.toLowerCase() === 'connection')
    .flatMap(([, value]) => value.split(','))
    .map((token) => token.trim().toLowerCase())
  return Object.fromEntries(
    entries.filter(([name, value]) => {
      const lower = name.toLowerCase()
      return (
        !UNSERVABLE_HEADERS.has(lower) &&
        !connectionScoped.includes(lower) &&
        !value.includes(MASKED_VALUE)
      )
    })
  )
}

// The driver lists every request the browser made, so its rows number calls as an intercepting rerun does.
function isDriverRow(row: NetworkRequest): row is DriverRow {
  return row.wallTime !== undefined
}

/** What a replayed rerun serves; occurrences count every driver row started in the preserved window, served or not. */
export function replayResponses(
  attempt: Pick<PreservedAttempt, 'networkRequests' | 'window'>
): ReplayResponse[] {
  // The snapshot also keeps a setup request still running at the test's start; the rerun counts from that start.
  const rows = attempt.networkRequests
    .filter(isDriverRow)
    .filter((row) => row.wallTime >= attempt.window.start)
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
