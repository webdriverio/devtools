// Convert the existing NetworkRequest shape into trace format
// `resource-snapshot` NDJSON entries (HAR-flavoured) for trace.zip.

import {
  NETWORK_CAPTURE_SOURCE,
  type NetworkCaptureSource,
  type NetworkRequest,
  type NetworkTimings,
  type RequestType
} from '@wdio/devtools-shared'

import { headerContentType } from './content-type.js'

/** Bodies below this inline as plain `text`; larger ones rely on `_sha1` only. */
const INLINE_BODY_TEXT_MAX_BYTES = 8 * 1024

/** HAR's own marker for a phase that does not apply. */
const HAR_PHASE_NOT_APPLICABLE = -1

export interface HarTimings {
  blocked?: number
  dns?: number
  connect?: number
  ssl?: number
  send: number
  wait: number
  receive: number
}

export interface HarResponseContent {
  size: number
  mimeType: string
  /** Inline body fallback for small textual bodies. */
  text?: string
  /** Content-addressed body resource name under `resources/`. */
  _sha1?: string
}

export interface ResourceSnapshotEntry {
  type: 'resource-snapshot'
  snapshot: {
    startedDateTime: string
    time: number
    request: {
      method: string
      url: string
      httpVersion: string
      cookies: unknown[]
      headers: { name: string; value: string }[]
      queryString: { name: string; value: string }[]
      headersSize: number
      bodySize: number
    }
    response: {
      status: number
      statusText: string
      httpVersion: string
      cookies: unknown[]
      headers: { name: string; value: string }[]
      content: HarResponseContent
      redirectURL: string
      headersSize: number
      bodySize: number
      /** Why the browser gave up on the request, beside any status it was
       *  answered with: a 404 script Chrome stops loading reads 404 here and
       *  `net::ERR_ABORTED` in this field. */
      _failureText?: string
    }
    cache: Record<string, never>
    timings: HarTimings
    /** The capture's own classification, which `content.mimeType` cannot
     *  carry for a source that saw no response headers. */
    _resourceType: RequestType
    _source?: NetworkCaptureSource
    /** A replayed rerun answered it from the baseline's recording. */
    _replayed?: true
    /** Sent and not yet answered when the trace was written; its `status` 0 is HAR's placeholder, not a failure. */
    _inFlight?: true
  }
}

/** The phases a capture measured, in HAR's shape; a capture that measured
 *  none reports the whole duration as `wait`, which is all it knows. */
function toHarTimings(
  timings: NetworkTimings | undefined,
  duration: number
): HarTimings {
  if (!timings) {
    return { send: 0, wait: Math.max(0, duration), receive: 0 }
  }
  return {
    blocked: timings.blocked ?? HAR_PHASE_NOT_APPLICABLE,
    dns: timings.dns ?? HAR_PHASE_NOT_APPLICABLE,
    connect: timings.connect ?? HAR_PHASE_NOT_APPLICABLE,
    ssl: timings.ssl ?? HAR_PHASE_NOT_APPLICABLE,
    send: timings.send ?? 0,
    wait: timings.wait ?? 0,
    receive: timings.receive ?? 0
  }
}

function toHeaderArray(
  h: Record<string, string> | undefined
): { name: string; value: string }[] {
  if (!h) {
    return []
  }
  return Object.entries(h).map(([name, value]) => ({ name, value }))
}

function toQueryString(url: string): { name: string; value: string }[] {
  try {
    const u = new URL(url)
    const out: { name: string; value: string }[] = []
    u.searchParams.forEach((value, name) => out.push({ name, value }))
    return out
  } catch {
    return []
  }
}

function toHarContent(
  entry: NetworkRequest,
  mimeType: string,
  bodySha1: string | undefined
): HarResponseContent {
  const content: HarResponseContent = { size: entry.size ?? 0, mimeType }
  const body = entry.responseBody
  if (body === undefined) {
    return content
  }
  if (Buffer.byteLength(body, 'utf8') < INLINE_BODY_TEXT_MAX_BYTES) {
    content.text = body
  }
  if (bodySha1) {
    content._sha1 = bodySha1
  }
  return content
}

export function networkRequestToHar(
  entry: NetworkRequest,
  opts: { bodySha1?: string } = {}
): ResourceSnapshotEntry {
  const startedDateTime = new Date(entry.timestamp).toISOString()
  const duration =
    entry.time ?? (entry.endTime ?? entry.startTime) - entry.startTime
  const answeredStatus = entry.response?.status ?? entry.status
  const status = answeredStatus ?? 0
  const inFlight =
    answeredStatus === undefined &&
    !entry.error &&
    entry.source !== NETWORK_CAPTURE_SOURCE.RESOURCE_TIMING
  const responseHeaders = entry.response?.headers ?? entry.responseHeaders
  const mimeType =
    entry.response?.mimeType || headerContentType(responseHeaders)
  return {
    type: 'resource-snapshot',
    snapshot: {
      startedDateTime,
      time: Math.max(0, duration),
      request: {
        method: entry.method,
        url: entry.url,
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: toHeaderArray(entry.requestHeaders ?? entry.headers),
        queryString: toQueryString(entry.url),
        headersSize: -1,
        bodySize: entry.requestBody ? entry.requestBody.length : -1
      },
      response: {
        status,
        statusText: entry.statusText ?? '',
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: toHeaderArray(responseHeaders),
        content: toHarContent(entry, mimeType, opts.bodySha1),
        redirectURL: '',
        headersSize: -1,
        bodySize: entry.size ?? -1,
        ...(entry.error ? { _failureText: entry.error } : {})
      },
      cache: {},
      timings: toHarTimings(entry.timings, duration),
      _resourceType: entry.type,
      ...(entry.source ? { _source: entry.source } : {}),
      ...(entry.replayed ? { _replayed: true as const } : {}),
      ...(inFlight ? { _inFlight: true as const } : {})
    }
  }
}
