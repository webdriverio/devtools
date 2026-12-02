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
