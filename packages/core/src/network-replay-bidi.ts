import { replayUrlParts, type ReplayResponse } from '@wdio/devtools-shared'

import { networkRowId } from './network-row-id.js'

/** A BiDi request header, in the shape `network.continueRequest` takes back. */
export interface BidiHeader {
  name: string
  value: { type: 'string'; value: string } | { type: 'base64'; value: string }
}

/** A request the browser holds at `beforeRequestSent` until an intercept answers it. */
export interface BlockedRequest {
  request: string
  method: string
  url: string
  headers?: BidiHeader[]
  intercepts: readonly string[]
  /** The network row this hop lands on (`networkRowId`), so an answer from the recording can mark it. */
  rowId: string
  /** A page load or form submit: the command that started it waits for it, so no later turn can release it. */
  navigation?: boolean
}

/** A BiDi URL pattern: a whole URL, or a URL's scheme, host, port and path, which matches it with any query. */
export type InterceptUrlPattern =
  | { type: 'string'; pattern: string }
  | {
      type: 'pattern'
      protocol: string
      hostname: string
      port?: string
      pathname?: string
    }

/** BiDi `network.addIntercept` parameters. */
export interface AddInterceptParams {
  phases: ['beforeRequestSent']
  urlPatterns: InterceptUrlPattern[]
}

/** BiDi `network.provideResponse` parameters. */
export interface ProvideResponseParams {
  request: string
  statusCode: number
  reasonPhrase?: string
  headers: { name: string; value: { type: 'string'; value: string } }[]
  body: { type: 'string'; value: string }
}

// A BiDi string pattern unescapes `\` and refuses an unescaped `(`, `)`, `*`, `{` or `}`.
const PATTERN_SPECIALS = /[\\*(){}]/g

const escapePattern = (text: string) => text.replace(PATTERN_SPECIALS, '\\$&')

/** The pattern that holds `url`: by its scheme, host, port and path (`replayUrlParts`, as `replayPathKey` reads
 *  them), so a request whose query changes each run is held too, unless `exact`. */
function patternOf(url: string, exact: boolean): InterceptUrlPattern {
  const parts = exact ? undefined : replayUrlParts(url)
  if (!parts) {
    return { type: 'string', pattern: escapePattern(url) }
  }
  return {
    type: 'pattern',
    protocol: parts.scheme,
    hostname: escapePattern(parts.host),
    ...(parts.port ? { port: parts.port } : {}),
    pathname: escapePattern(parts.pathname)
  }
}

/** Holds each URL by its path, or whole where `exact` says so (a page load, or a path a page also loaded from). */
export function addInterceptParams(
  urls: readonly string[],
  exact: (url: string) => boolean = () => true
): AddInterceptParams {
  const patterns = new Map<string, InterceptUrlPattern>()
  for (const url of urls) {
    const pattern = patternOf(url, exact(url))
    patterns.set(JSON.stringify(pattern), pattern)
  }
  return { phases: ['beforeRequestSent'], urlPatterns: [...patterns.values()] }
}

export function provideResponseParams(
  request: string,
  response: ReplayResponse
): ProvideResponseParams {
  return {
    request,
    statusCode: response.status,
    ...(response.statusText ? { reasonPhrase: response.statusText } : {}),
    headers: Object.entries(response.headers).map(([name, value]) => ({
      name,
      value: { type: 'string', value }
    })),
    body: { type: 'string', value: response.body }
  }
}

/** A `network.beforeRequestSent` event's blocked request, or undefined for one no intercept holds. */
export function blockedRequestOf(params: unknown): BlockedRequest | undefined {
  const event = params as {
    isBlocked?: boolean
    intercepts?: string[]
    redirectCount?: number
    navigation?: string | null
    request?: {
      request?: string
      method?: string
      url?: string
      headers?: BidiHeader[]
    }
  }
  if (!event?.isBlocked || !event.request?.request) {
    return undefined
  }
  return {
    request: event.request.request,
    method: event.request.method || 'GET',
    url: event.request.url ?? '',
    ...(event.request.headers ? { headers: event.request.headers } : {}),
    intercepts: event.intercepts ?? [],
    rowId: networkRowId(event.request.request, event.redirectCount),
    ...(event.navigation ? { navigation: true } : {})
  }
}
