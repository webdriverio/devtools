import { headerContentType } from './content-type.js'
import { isFailedRequest } from './network-status.js'
import { networkRequestWindow } from './network-window.js'
import type { CommandLog, NetworkRequest } from './types.js'

/** The rules look at what the page last received; reading every body of a long run would hold it all in memory. */
const MAX_BODIES = 40
const MAX_BODY_BYTES = 500_000

const holdsData = (request: NetworkRequest): boolean =>
  isFailedRequest(request) ||
  /json/i.test(
    request.response?.mimeType || headerContentType(request.responseHeaders)
  )

/** The requests whose stored body can say why `failed` did, for a trace that keeps bodies apart from its rows. */
export function requestsWorthReading(
  requests: readonly NetworkRequest[],
  failed: CommandLog
): NetworkRequest[] {
  return requests
    .filter(
      (request) =>
        holdsData(request) &&
        (request.size ?? 0) <= MAX_BODY_BYTES &&
        networkRequestWindow(request).start <= failed.timestamp
    )
    .slice(-MAX_BODIES)
}
