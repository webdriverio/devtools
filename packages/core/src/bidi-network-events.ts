import { requestDestination, type NetworkRequest } from '@wdio/devtools-shared'

import type { BidiHandlerSinks, BidiLogger } from './bidi.js'
import { arrayHeadersToObject } from './bidi-headers.js'
import {
  bidiResponseTiming,
  wallTimeOf,
  type FetchTimings
} from './bidi-timing.js'
import {
  failedRowFields,
  forgetStartedResponse,
  handleBidiResponseStarted,
  startedCall,
  type StartedResponse
} from './bidi-started-response.js'
import { errorMessage } from './error.js'
import { getRequestType } from './net.js'
import { hopRowId } from './network-row-id.js'
import { PageBodies } from './page-bodies.js'

interface BeforeRequestSentEvent {
  /** How many redirects led to this hop; 0 or absent for the request itself. */
  redirectCount?: number
  /** Set when the request loads a page. */
  navigation?: unknown
  request?: {
    request?: string
    url?: string
    method?: string
    headers?: unknown
    timings?: FetchTimings
    destination?: unknown
    initiatorType?: unknown
  }
  id?: string
  timestamp?: number
}

interface ResponseCompletedEvent {
  redirectCount?: number
  request?: { request?: string; timings?: FetchTimings }
  id?: string
  timestamp?: number
  response?: {
    status?: number
    statusText?: string
    headers?: unknown
    mimeType?: string
    bytesReceived?: number
    fromCache?: boolean
  }
}

interface FetchErrorEvent {
  redirectCount?: number
  request?: { request?: string; timings?: FetchTimings }
  id?: string
  timestamp?: number
  errorText?: string
}

const finiteOrUndefined = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

/** The most rows a session tracks; past it the oldest closed row goes first. */
export const MAX_TRACKED_REQUESTS = 5000

function remember(
  rows: Map<string, NetworkRequest>,
  id: string,
  entry: NetworkRequest
): void {
  rows.set(id, entry)
  if (rows.size <= MAX_TRACKED_REQUESTS) {
    return
  }
  // A row still open keeps its place: its answer has somewhere to land.
  for (const [key, row] of rows) {
    if (row.status !== undefined) {
      rows.delete(key)
      return
    }
  }
  rows.delete(rows.keys().next().value as string)
}

export function handleBidiRequestSent(
  rawEvent: unknown,
  rows: Map<string, NetworkRequest>,
  sinks: BidiHandlerSinks,
  log: BidiLogger
): void {
  const event = rawEvent as BeforeRequestSentEvent
  try {
    const rowId = hopRowId(rawEvent)
    // selenium-webdriver's NetworkInspector hands every network event to every
    // subscriber's callback, so response and failure events reach this
    // handler too; taken as requests they pushed or reopened rows.
    const shape = rawEvent as { response?: unknown; errorText?: unknown }
    if (!rowId || shape?.response || shape?.errorText) {
      return
    }
    // The same hop sent again replaces its row.
    const sameHop = rows.get(rowId)
    const destination = requestDestination(event?.request, event?.navigation)
    const entry: NetworkRequest = {
      id: rowId,
      url: event?.request?.url ?? '',
      method: event?.request?.method ?? 'GET',
      requestHeaders: arrayHeadersToObject(event?.request?.headers),
      timestamp: sameHop?.timestamp ?? Date.now(),
      startTime: sameHop?.startTime ?? Number(event?.timestamp ?? Date.now()),
      ...wallTimeOf(sameHop?.wallTime ?? event?.timestamp),
      ...(destination === undefined ? {} : { destination }),
      type: getRequestType(event?.request?.url ?? '')
    }
    remember(rows, rowId, entry)
    if (sameHop) {
      sinks.replaceNetworkRequest(rowId, entry)
    } else {
      sinks.pushNetworkRequest(entry)
    }
  } catch (err) {
    log('warn', `beforeRequestSent threw: ${errorMessage(err)}`)
  }
}

export function handleBidiResponseCompleted(
  rawEvent: unknown,
  rows: Map<string, NetworkRequest>,
  sinks: BidiHandlerSinks,
  log: BidiLogger
): void {
  const event = rawEvent as ResponseCompletedEvent
  try {
    const rowId = hopRowId(rawEvent)
    const previous = rowId ? rows.get(rowId) : undefined
    // A request event delivered here (see handleBidiRequestSent) carries no
    // response; finalizing on it emptied the row.
    if (!previous || !event?.response) {
      return
    }
    // Chrome reports a cache hit with the timings of the fetch that filled the cache.
    const { endTime, time } = bidiResponseTiming(
      event.response.fromCache ? undefined : event?.request?.timings,
      previous.startTime,
      event?.timestamp
    )
    const finalized: NetworkRequest = {
      ...previous,
      status: Number(event?.response?.status) || previous.status,
      statusText: event?.response?.statusText ?? previous.statusText,
      responseHeaders: arrayHeadersToObject(event?.response?.headers),
      type: getRequestType(previous.url, event?.response?.mimeType),
      endTime,
      time,
      // A measured 0 (a 204, a cache hit) is kept: it shows as 0 B, not as unknown.
      size: finiteOrUndefined(event?.response?.bytesReceived)
    }
    remember(rows, finalized.id, finalized)
    sinks.replaceNetworkRequest(finalized.id, finalized)
  } catch (err) {
    log('warn', `responseCompleted threw: ${errorMessage(err)}`)
  }
}

/** A request the browser gave up on: closed as a failure, so it never sits in
 *  the Network tab as pending. A hop the browser had already answered keeps
 *  that answer's status beside the error. */
export function handleBidiFetchError(
  rawEvent: unknown,
  rows: Map<string, NetworkRequest>,
  sinks: BidiHandlerSinks,
  log: BidiLogger,
  started: Map<string, StartedResponse> = new Map()
): void {
  const event = rawEvent as FetchErrorEvent
  try {
    const rowId = hopRowId(rawEvent)
    const previous = rowId ? rows.get(rowId) : undefined
    // The inspector delivers every network event here too; only a failure
    // carries `errorText`.
    if (!rowId || !previous || typeof event?.errorText !== 'string') {
      return
    }
    const { endTime, time } = bidiResponseTiming(
      event?.request?.timings,
      previous.startTime,
      event?.timestamp
    )
    const answered = started.get(rowId)
    started.delete(rowId)
    const finalized: NetworkRequest = {
      ...previous,
      ...failedRowFields(previous.url, event.errorText, answered),
      endTime,
      time
    }
    remember(rows, finalized.id, finalized)
    sinks.replaceNetworkRequest(finalized.id, finalized)
  } catch (err) {
    log('warn', `fetchError threw: ${errorMessage(err)}`)
  }
}

/**
 * One session's BiDi network events made into rows: each request hop is listed
 * when it is sent and closed in place by the answer or failure that names it.
 * Every adapter feeds its BiDi network events here, whichever client delivers
 * them, so a row is built one way.
 */
export class BidiNetworkEvents {
  /** Each hop's row, by `networkRowId`. */
  readonly #rows = new Map<string, NetworkRequest>()
  /** Each hop's answer once it started, until the hop completes: a failure after it keeps that answer's status. */
  readonly #started = new Map<string, StartedResponse>()
  readonly #sinks: BidiHandlerSinks
  readonly #log: BidiLogger
  readonly #pageBodies: PageBodies

  constructor(
    sinks: BidiHandlerSinks,
    log: BidiLogger,
    pageBodies: PageBodies = new PageBodies()
  ) {
    this.#sinks = sinks
    this.#log = log
    this.#pageBodies = pageBodies
  }

  requestSent(event: unknown): void {
    handleBidiRequestSent(event, this.#rows, this.#sinks, this.#log)
    // Chrome can deliver a hop's responseStarted first.
    this.#markStarted(event)
  }

  responseStarted(event: unknown): void {
    handleBidiResponseStarted(event, this.#started, this.#log)
    this.#markStarted(event)
  }

  /** Gives an open call row its started answer's status, whichever of the two events came last (`startedCall`). */
  #markStarted(event: unknown): void {
    const rowId = hopRowId(event)
    const row = rowId
      ? startedCall(this.#rows.get(rowId), this.#started.get(rowId))
      : undefined
    if (row) {
      remember(this.#rows, row.id, row)
      this.#sinks.replaceNetworkRequest(row.id, row)
    }
  }

  /** Closes the row a response answers, then reads a page load's HTML onto it. A completed hop can no longer fail, so its
   *  started answer is not needed. */
  responseCompleted(event: unknown): void {
    forgetStartedResponse(event, this.#started)
    handleBidiResponseCompleted(event, this.#rows, this.#sinks, this.#log)
    this.#pageBodies.attachToRows(
      event,
      this.#rows,
      this.#sinks.replaceNetworkRequest
    )
  }

  /** What the page has asked for since then: nothing, something still loading, or only things that finished. */
  activitySince(wallTime: number): 'none' | 'loading' | 'done' {
    let activity: 'none' | 'done' = 'none'
    for (const row of this.#rows.values()) {
      if (row.timestamp >= wallTime) {
        if (row.endTime === undefined) {
          return 'loading'
        }
        activity = 'done'
      }
    }
    return activity
  }

  /** A new session on the same client: its request ids name none of these rows. */
  reset(): void {
    this.#rows.clear()
    this.#started.clear()
  }

  fetchError(event: unknown): void {
    handleBidiFetchError(
      event,
      this.#rows,
      this.#sinks,
      this.#log,
      this.#started
    )
  }
}
