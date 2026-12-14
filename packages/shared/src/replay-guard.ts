/**
 * A replay's guard against requests the recording does not have: the page refuses a fetch or XHR whose method, origin
 * and path the preserved run never requested, before it leaves the page. ChromeDriver runs a BiDi command only once a
 * classic one returns, so holding every request at the intercept to decide would deadlock a classic page load.
 */

/** The global the replay's preload sets before the collector's, which the collector reads at each fetch and XHR. */
export const REPLAY_GUARD_GLOBAL = '__wdioReplayGuard'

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
}

/** A request's method, origin and path, without its query or fragment: a replay matches a request whose query changes
 *  every run (a cache buster, a session id) by it once its exact URL misses. Any other scheme keeps its whole URL. */
export function replayPathKey(method: string, url: string): string {
  const upper = method.toUpperCase()
  let parsed: URL | undefined
  try {
    parsed = new URL(url)
  } catch {
    parsed = undefined
  }
  if (parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return `${upper} ${parsed.origin}${parsed.pathname}`
  }
  return `${upper} ${url.split('#')[0]}`
}

/** The guard's preload: only the top frame is guarded, as only it replays in order. */
export function replayGuardPreload(guard: ReplayGuard): string {
  return `() => { if (window === window.top) { window.${REPLAY_GUARD_GLOBAL} = ${JSON.stringify(guard)} } }`
}

/** The guard a recording gives the page: every path it requested, its hooks' included. */
export function replayGuardOf(
  requests: readonly Pick<RecordedRequest, 'method' | 'url'>[]
): ReplayGuard {
  return {
    paths: [
      ...new Set(
        requests.map((request) => replayPathKey(request.method, request.url))
      )
    ]
  }
}
