import type { NetworkRequest } from './types.js'

type TimedRequest = Pick<
  NetworkRequest,
  'timestamp' | 'startTime' | 'endTime' | 'wallTime'
>

/** Epoch span; `startTime`/`endTime` are on per-source clocks, so only their difference is used. */
export function networkRequestWindow(request: TimedRequest): {
  start: number
  end: number
} {
  const start = request.wallTime ?? request.timestamp
  if (request.endTime === undefined) {
    return { start, end: Number.POSITIVE_INFINITY }
  }
  return {
    start,
    end: start + Math.max(0, request.endTime - request.startTime)
  }
}

export function networkRequestOverlaps(
  request: TimedRequest,
  window: { start: number; end: number }
): boolean {
  const span = networkRequestWindow(request)
  return span.end >= window.start && span.start <= window.end
}
