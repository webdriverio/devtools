import type { NetworkRequest } from './types.js'

/** Start gap within which a driver row and the page's row for one fetch/XHR are the same request. */
export const NETWORK_TWIN_TOLERANCE_MS = 1000

type TwinShape = Pick<
  NetworkRequest,
  'url' | 'method' | 'type' | 'source' | 'wallTime' | 'timestamp'
>

/** Every driver source (BiDi, the performance log) stamps `wallTime`; the page never does. */
export function isDriverNetworkRow<
  T extends Pick<NetworkRequest, 'wallTime' | 'timestamp'>
>(row: T): row is T & { wallTime: number } {
  return row.wallTime !== undefined
}

/** A fetch/XHR the collector's patch recorded: the only row that carries bodies. */
export function isPageCallRow(
  row: Pick<NetworkRequest, 'wallTime' | 'source' | 'type'>
): boolean {
  return (
    row.wallTime === undefined &&
    row.source === undefined &&
    (row.type === 'fetch' || row.type === 'xhr')
  )
}

const SCHEME = /^[a-z][a-z\d+.-]*:/i
const ORIGIN = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i

/** The patch keeps a fetch URL as written, so it is matched against the browser's absolute URL by the form it was written in. */
export function sameRequestUrl(pageUrl: string, driverUrl: string): boolean {
  const page = pageUrl.split('#')[0]
  if (SCHEME.test(page)) {
    return page === driverUrl
  }
  if (page.startsWith('//')) {
    return driverUrl.replace(SCHEME, '') === page
  }
  const path = driverUrl.replace(ORIGIN, '')
  if (page.startsWith('/')) {
    return path === page
  }
  const tail = page.replace(/^\.\//, '')
  return tail.length > 0 && path.endsWith(`/${tail}`)
}

export function isNetworkTwin(page: TwinShape, driver: TwinShape): boolean {
  return (
    isPageCallRow(page) &&
    isDriverNetworkRow(driver) &&
    page.method === driver.method &&
    sameRequestUrl(page.url, driver.url) &&
    Math.abs((driver.wallTime ?? 0) - page.timestamp) <=
      NETWORK_TWIN_TOLERANCE_MS
  )
}

/** When a row started: the browser's clock for a driver row, the epoch timestamp otherwise. */
export function networkRowStart(
  row: Pick<NetworkRequest, 'wallTime' | 'timestamp'>
): number {
  return row.wallTime ?? row.timestamp
}

type RedirectShape = Pick<
  NetworkRequest,
  | 'url'
  | 'status'
  | 'responseHeaders'
  | 'wallTime'
  | 'timestamp'
  | 'startTime'
  | 'endTime'
>

/** When a redirect was answered, on the same clock as its start; its next hop is sent right after. */
export function redirectAnsweredAt(
  row: Pick<NetworkRequest, 'wallTime' | 'timestamp' | 'startTime' | 'endTime'>
): number {
  return (
    networkRowStart(row) +
    Math.max(0, (row.endTime ?? row.startTime) - row.startTime)
  )
}

/** The statuses fetch and XHR follow; a 300, 304 or 305 with a `Location` is answered, not followed. */
const FOLLOWED_REDIRECTS = new Set([301, 302, 303, 307, 308])

/** Where a followed redirect's `Location` sends the browser next, absolute and without its fragment; undefined for any other row. */
export function redirectTarget(
  row: Pick<NetworkRequest, 'url' | 'status' | 'responseHeaders'>
): string | undefined {
  if (row.status === undefined || !FOLLOWED_REDIRECTS.has(row.status)) {
    return undefined
  }
  const location = Object.entries(row.responseHeaders ?? {}).find(
    ([name]) => name.toLowerCase() === 'location'
  )?.[1]
  if (!location) {
    return undefined
  }
  try {
    const target = new URL(location, row.url)
    target.hash = ''
    return target.href
  } catch {
    return undefined
  }
}

/** Whether the next hop re-sends this redirected request's body: fetch turns a POST answered 301/302, and anything answered 303, into a bodiless GET, and keeps the method and body otherwise. */
export function redirectKeepsBody(
  row: Pick<NetworkRequest, 'status' | 'method'>
): boolean {
  const post = row.method.toUpperCase() === 'POST'
  return (
    row.status === 307 ||
    row.status === 308 ||
    ((row.status === 301 || row.status === 302) && !post)
  )
}

/** Whether `next` is the request the browser sent on `from`'s redirect: the URL its `Location` names, started after it and within `NETWORK_TWIN_TOLERANCE_MS` of its answer. */
export function isRedirectHop(
  from: RedirectShape,
  next: Pick<NetworkRequest, 'url' | 'wallTime' | 'timestamp'>
): boolean {
  const start = networkRowStart(next)
  return (
    next.url === redirectTarget(from) &&
    start >= networkRowStart(from) &&
    start - redirectAnsweredAt(from) <= NETWORK_TWIN_TOLERANCE_MS
  )
}

/** What a page row adds to its driver twin. */
export function pageCallBodies(
  row: Pick<NetworkRequest, 'requestBody' | 'responseBody'>
): Pick<NetworkRequest, 'requestBody' | 'responseBody'> {
  return {
    ...(row.requestBody === undefined ? {} : { requestBody: row.requestBody }),
    ...(row.responseBody === undefined
      ? {}
      : { responseBody: row.responseBody })
  }
}
