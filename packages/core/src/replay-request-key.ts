/** A URL as a browser sends it: without its fragment. */
export function withoutFragment(url: string): string {
  return url.split('#')[0]
}

/** A request's identity in a replay: its method and URL without the fragment, which a browser never sends. The
 *  responder and the ordered hold key requests with it alike, so a request the hold releases is the one answered. */
export function replayRequestKey(method: string, url: string): string {
  return `${method.toUpperCase()} ${withoutFragment(url)}`
}
