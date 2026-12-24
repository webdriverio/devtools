/**
 * What a replay knows a request by, and its guard against requests the recording does not have: the page refuses a
 * fetch or XHR whose method, origin and path the preserved run never requested, before it leaves the page. ChromeDriver
 * runs a BiDi command only once a classic one returns, so holding every request at the intercept to decide would
 * deadlock a classic page load.
 */

/** The global the replay's preload sets before the collector's, which the collector reads at each fetch and XHR. */
export const REPLAY_GUARD_GLOBAL = '__wdioReplayGuard'

/** Blocked requests a run keeps for its end-of-run note; a page stuck retrying one is listed by its first tries. */
export const REPLAY_MAX_BLOCKED = 200

/** Blocked requests the end-of-run note names before it counts the rest. */
export const REPLAY_BLOCKED_SHOWN = 10

/** What the page is told: the recorded requests' `replayPathKey`s. */
export interface ReplayGuard {
  paths: string[]
}

/** A request the preserved run made, from the backend's `requests` list. */
export interface RecordedRequest {
  method: string
  /** Absolute, as the browser reported it. */
  url: string
  /** Made before the preserved test started (a hook): known to the guard, but not one of the calls a replay counts. */
  beforeTest?: true
  /** Loaded a page (a navigation): known whether or not its body was kept, since holding a page load can stall it. */
  pageLoad?: true
  /** A page load the server answered with what the recording could not keep: held only to be let through and reported. */
  unkept?: true
  /** A fetch or XHR: a replay holds it, kept body or not, so a call beyond the recorded ones is failed. A page's own
   *  resources are never held for this, since a held one can stall the page load a classic command waits on. */
  call?: true
  /** A call the recorded run never got an answer to (a long poll still open when it ended): a replay leaves it
   *  unanswered too, rather than letting it reach the server. */
  unanswered?: true
  /** A call that failed in the recorded run (its host did not answer): a replay fails it too. */
  failed?: true
}

/** A URL as a browser sends it: without its fragment. */
export function withoutFragment(url: string): string {
  return url.split('#')[0]
}

/** A request's identity in a replay: its method and URL without the fragment, which a browser never sends. The
 *  responder and the ordered hold key requests with it alike, so a request the hold releases is the one answered. */
export function replayRequestKey(method: string, url: string): string {
  return `${method.toUpperCase()} ${withoutFragment(url)}`
}

/** An http(s) URL's parts as WHATWG URL serializes them (host lower-cased, an IPv6 host bracketed, a default port
 *  dropped, the path's dot segments resolved and its unsafe characters percent-encoded); undefined for any other URL. */
export interface ReplayUrlParts {
  scheme: 'http' | 'https'
  host: string
  port?: string
  pathname: string
}

export function replayUrlParts(url: string): ReplayUrlParts | undefined {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return undefined
  }
  return {
    scheme: parsed.protocol === 'http:' ? 'http' : 'https',
    host: parsed.hostname,
    ...(parsed.port ? { port: parsed.port } : {}),
    pathname: parsed.pathname
  }
}

/** A request's method, origin and path, without its query or fragment: a replay matches a request whose query changes
 *  every run (a cache buster, a session id) by it once its exact URL misses. Any other scheme keeps its whole URL. */
export function replayPathKey(method: string, url: string): string {
  const upper = method.toUpperCase()
  const parts = replayUrlParts(url)
  if (!parts) {
    return `${upper} ${withoutFragment(url)}`
  }
  const port = parts.port ? `:${parts.port}` : ''
  return `${upper} ${parts.scheme}://${parts.host}${port}${parts.pathname}`
}

/** How a blocked request is named in a run's note: its method, upper-cased, and absolute URL. */
export function replayRequestLabel(method: string, url: string): string {
  return `${method.toUpperCase()} ${url}`
}

/** The end-of-run note for what a replay blocked: the first `REPLAY_BLOCKED_SHOWN`, then a count of the rest. */
export function replayBlockedNote(blocked: readonly string[]): string {
  const shown = blocked.slice(0, REPLAY_BLOCKED_SHOWN).join(', ')
  const more =
    blocked.length > REPLAY_BLOCKED_SHOWN
      ? ` and ${blocked.length - REPLAY_BLOCKED_SHOWN} more`
      : ''
  return `replay: blocked ${blocked.length} request(s) the recording does not have: ${shown}${more}`
}

/** JSON as a script literal: `<`, `>`, `/` and the line and paragraph separators are written as escapes, so no
 *  recorded URL can end the literal or the script it sits in. */
function scriptLiteral(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>/\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

/** The guard's preload: only the top frame is guarded, as only it replays in order. */
export function replayGuardPreload(guard: ReplayGuard): string {
  return `() => { if (window === window.top) { window.${REPLAY_GUARD_GLOBAL} = ${scriptLiteral(guard)} } }`
}

/** The guard a recording gives the page: every path it requested, its hooks' included. A recording from a backend
 *  that predates the request list has its responses stand for it; an empty list is a recording that made none. */
export function replayGuardOf(recording: {
  responses: readonly Pick<RecordedRequest, 'method' | 'url'>[]
  requests?: readonly Pick<RecordedRequest, 'method' | 'url'>[]
}): ReplayGuard {
  const requests = recording.requests ?? recording.responses
  return {
    paths: [
      ...new Set(
        requests.map((request) => replayPathKey(request.method, request.url))
      )
    ]
  }
}
