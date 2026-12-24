import {
  networkRequestWindow,
  type NetworkRequest
} from '@wdio/devtools-shared'

/** The stretch of the run the listed requests cover, which the waterfall column stands for. */
export interface WaterfallScale {
  start: number
  duration: number
}

/** A bar narrower than this many percent of the column could not be seen. */
const MIN_WIDTH = 2

/** How long a request took; 0 while it is in flight, or when nothing timed it. */
function durationOf({ time, startTime, endTime }: NetworkRequest): number {
  const took = Number.isFinite(time) ? time : endTime && endTime - startTime
  return Math.max(0, took ?? 0)
}

export function networkWindow(
  requests: readonly NetworkRequest[]
): WaterfallScale {
  let start = Infinity
  let end = -Infinity
  for (const request of requests) {
    const from = networkRequestWindow(request).start
    start = Math.min(start, from)
    end = Math.max(end, from + durationOf(request))
  }
  return requests.length
    ? { start, duration: end - start }
    : { start: 0, duration: 0 }
}

/** When a request ran within `scale`, in percent of the column; no width for one that has not ended or was never timed. */
export function waterfallBar(
  request: NetworkRequest,
  { start, duration }: WaterfallScale
): { offset: number; width: number } {
  const from = networkRequestWindow(request).start
  const took = durationOf(request)
  if (duration <= 0 || took <= 0) {
    return { offset: 0, width: 0 }
  }
  const width = Math.min(100, Math.max(MIN_WIDTH, (took / duration) * 100))
  return {
    offset: Math.min(100 - width, ((from - start) / duration) * 100),
    width
  }
}
