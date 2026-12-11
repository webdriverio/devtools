import { createRequire } from 'node:module'
import type {
  ConsoleLog,
  LogLevel,
  NetworkRequest
} from '@wdio/devtools-shared'
import {
  LOG_SOURCES,
  chromeLogLevelToLogLevel,
  type LogSource
} from '@wdio/devtools-shared'
import { NEVER_ABORTED } from './capture-call-guard.js'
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
  type StartedResponse
} from './bidi-started-response.js'
import { errorMessage } from './error.js'
import { getRequestType } from './net.js'
import { networkRowId } from './network-row-id.js'
import { PageBodies } from './page-bodies.js'
import type { ReplayedRequests } from './replayed-requests.js'

export { arrayHeadersToObject }

/** Generic sinks the BiDi handlers push into; {@link buildBidiSinks} wires them to a capturer. */
export interface BidiHandlerSinks {
  pushConsoleLog: (entry: ConsoleLog) => void
  pushNetworkRequest: (entry: NetworkRequest) => void
  replaceNetworkRequest: (id: string, entry: NetworkRequest) => void
}

/** The capturer state BiDi events land in; `bidiNetworkObserved` is the evidence latch that gates the page's own rows. */
export interface BidiSinkTarget {
  consoleLogs: ConsoleLog[]
  /** Upserts by id, so a row the page's patch also reported keeps that row's bodies. */
  recordNetworkRequests(reqs: NetworkRequest[]): void
  sendUpstream(event: string, data: unknown): void
  bidiNetworkObserved: boolean
  /** The requests a replayed rerun answered from the recording; their rows are marked `replayed`. */
  replayedRequests?: ReplayedRequests
}

// Every BiDi row passes here, its id the hop's `networkRowId`, so a row closed or re-listed with its page body keeps the mark.
const marked = (target: BidiSinkTarget, id: string, entry: NetworkRequest) =>
  target.replayedRequests?.mark(id, entry) ?? entry

/** Route BiDi events into the target's arrays and upstream; `onConsoleEntry` runs before each console entry is kept. */
export function buildBidiSinks(
  target: BidiSinkTarget,
  onConsoleEntry?: () => void
): BidiHandlerSinks {
  return {
    pushConsoleLog: (entry) => {
      onConsoleEntry?.()
      target.consoleLogs.push(entry)
      target.sendUpstream('consoleLogs', [entry])
    },
    pushNetworkRequest: (entry) => {
      target.bidiNetworkObserved = true
      target.recordNetworkRequests([marked(target, entry.id, entry)])
    },
    replaceNetworkRequest: (id, entry) => {
      target.bidiNetworkObserved = true
      target.recordNetworkRequests([marked(target, id, { ...entry, id })])
    }
  }
}

/**
 * Resolve a `selenium-webdriver/<subpath>` module from the user's install
 * (preferred) or the package's local install (fallback). Returns `null` if
 * neither resolves — caller should treat as "BiDi not available on this
 * runtime" and degrade gracefully.
 *
 * Used by both selenium-devtools and (when wired up) nightwatch-devtools —
 * both ship selenium-webdriver-style drivers under the hood.
 */
export function loadSeleniumSubmodule<T = unknown>(subpath: string): T | null {
  try {
    const userRequire = createRequire(`${process.cwd()}/`)
    return userRequire(`selenium-webdriver/${subpath}`) as T
  } catch {
    try {
      const localRequire = createRequire(import.meta.url)
      return localRequire(`selenium-webdriver/${subpath}`) as T
    } catch {
      return null
    }
  }
}

export type BidiLogger = (level: 'info' | 'warn', message: string) => void
export type InspectorFactory = (driver: unknown) => Promise<unknown>

interface LogInspector {
  onConsoleEntry: (cb: (entry: unknown) => void) => Promise<void>
  onJavascriptException: (cb: (exc: unknown) => void) => Promise<void>
}

interface NetworkInspector {
  beforeRequestSent: (cb: (e: unknown) => void) => Promise<void>
  responseCompleted: (cb: (e: unknown) => void) => Promise<void>
  fetchError?: (cb: (e: unknown) => void) => Promise<void>
  /** The connection the inspector subscribed on, for one without the hook. */
  bidi?: {
    subscribe: (events: string | string[]) => Promise<unknown>
    socket?: {
      on: (event: 'message', listener: (raw: unknown) => void) => void
    }
  }
}

export function handleBidiConsoleEntry(
  rawEntry: unknown,
  sinks: BidiHandlerSinks,
  log: BidiLogger
): void {
  const entry = rawEntry as {
    level?: string
    type?: string
    text?: string
    message?: string
    timestamp?: number
  }
  try {
    const level = (entry?.level ?? entry?.type ?? 'info').toString()
    const text = entry?.text ?? entry?.message ?? ''
    sinks.pushConsoleLog({
      timestamp: Number(entry?.timestamp) || Date.now(),
      type: chromeLogLevelToLogLevel(level) as LogLevel,
      args: [text],
      source: LOG_SOURCES.BROWSER as LogSource
    })
  } catch (err) {
    log('warn', `onConsoleEntry handler threw: ${errorMessage(err)}`)
  }
}

export function handleBidiJsException(
  rawExc: unknown,
  sinks: BidiHandlerSinks,
  log: BidiLogger
): void {
  const exception = rawExc as { text?: string; message?: string }
  try {
    const text = exception?.text ?? exception?.message ?? String(rawExc)
    const trimmed = String(text).replace(/\s+/g, ' ').slice(0, 200)
    log(
      'warn',
      `🐛 JS error in page: ${trimmed}${String(text).length > 200 ? '…' : ''}`
    )
    sinks.pushConsoleLog({
      timestamp: Date.now(),
      type: 'error',
      args: [text],
      source: LOG_SOURCES.BROWSER as LogSource
    })
  } catch (err) {
    log('warn', `onJavascriptException handler threw: ${errorMessage(err)}`)
  }
}

/** Opens once every subscription of a setup has answered within its ceiling; a setup that runs out never opens, so the page's own capture stays the session's. */
interface SetupGate {
  open: boolean
}

/** `handler` as a listener that does nothing until `gate` opens or once `signal` aborts, so an event delivered during a setup that then times out sets no BiDi evidence. */
function whileServing<E>(
  gate: SetupGate,
  signal: AbortSignal,
  handler: (event: E) => void
): (event: E) => void {
  return (event) => {
    if (gate.open && !signal.aborted) {
      handler(event)
    }
  }
}

export async function attachLogInspector(
  driver: unknown,
  factory: InspectorFactory,
  sinks: BidiHandlerSinks,
  log: BidiLogger,
  signal: AbortSignal
): Promise<boolean> {
  try {
    const inspector = (await factory(driver)) as LogInspector
    const gate: SetupGate = { open: false }
    if (signal.aborted) {
      return false
    }
    await inspector.onConsoleEntry(
      whileServing(gate, signal, (e) => handleBidiConsoleEntry(e, sinks, log))
    )
    if (signal.aborted) {
      return false
    }
    await inspector.onJavascriptException(
      whileServing(gate, signal, (e) => handleBidiJsException(e, sinks, log))
    )
    if (signal.aborted) {
      return false
    }
    gate.open = true
    log('info', '✓ BiDi LogInspector attached (console + JS exceptions)')
    return true
  } catch (err) {
    log('warn', `BiDi LogInspector attach failed: ${errorMessage(err)}`)
    return false
  }
}

interface BeforeRequestSentEvent {
  /** How many redirects led to this hop; 0 or absent for the request itself. */
  redirectCount?: number
  request?: {
    request?: string
    url?: string
    method?: string
    headers?: unknown
    timings?: FetchTimings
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
  }
}

/** Rows a session has seen, by row id (`networkRowId`): an answer or failure
 *  closes the row of the hop it names, whatever order the hops arrive in. */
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
    const requestId = String(event?.request?.request ?? event?.id ?? '')
    // selenium-webdriver's NetworkInspector hands every network event to every
    // subscriber's callback, so response and failure events reach this
    // handler too; taken as requests they pushed or reopened rows.
    const shape = rawEvent as { response?: unknown; errorText?: unknown }
    if (!requestId || shape?.response || shape?.errorText) {
      return
    }
    const rowId = networkRowId(requestId, event?.redirectCount)
    // The same hop sent again replaces its row.
    const sameHop = rows.get(rowId)
    const entry: NetworkRequest = {
      id: rowId,
      url: event?.request?.url ?? '',
      method: event?.request?.method ?? 'GET',
      requestHeaders: arrayHeadersToObject(event?.request?.headers),
      timestamp: sameHop?.timestamp ?? Date.now(),
      startTime: sameHop?.startTime ?? Number(event?.timestamp ?? Date.now()),
      ...wallTimeOf(sameHop?.wallTime ?? event?.timestamp),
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
    const requestId = String(event?.request?.request ?? event?.id ?? '')
    const previous = rows.get(networkRowId(requestId, event?.redirectCount))
    // A request event delivered here (see handleBidiRequestSent) carries no
    // response; finalizing on it emptied the row.
    if (!previous || !event?.response) {
      return
    }
    const { endTime, time } = bidiResponseTiming(
      event?.request?.timings,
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
      size: Number(event?.response?.bytesReceived) || undefined
    }
    remember(rows, finalized.id, finalized)
    sinks.replaceNetworkRequest(finalized.id, finalized)
  } catch (err) {
    log('warn', `responseCompleted threw: ${errorMessage(err)}`)
  }
}

/** Closes a response's row, then reads a page load's HTML onto it. */
const onResponseCompleted =
  (
    rows: Map<string, NetworkRequest>,
    sinks: BidiHandlerSinks,
    log: BidiLogger,
    pageBodies: PageBodies
  ) =>
  (event: unknown) => {
    handleBidiResponseCompleted(event, rows, sinks, log)
    pageBodies.attachToRows(event, rows, sinks.replaceNetworkRequest)
  }

interface FetchErrorEvent {
  redirectCount?: number
  request?: { request?: string; timings?: FetchTimings }
  id?: string
  timestamp?: number
  errorText?: string
}

/** A request the browser gave up on: closed as a failure, as the WDIO service
 *  closes its own, so it never sits in the Network tab as pending. A hop the
 *  browser had already answered keeps that answer's status beside the error. */
export function handleBidiFetchError(
  rawEvent: unknown,
  rows: Map<string, NetworkRequest>,
  sinks: BidiHandlerSinks,
  log: BidiLogger,
  started: Map<string, StartedResponse> = new Map()
): void {
  const event = rawEvent as FetchErrorEvent
  try {
    const requestId = String(event?.request?.request ?? event?.id ?? '')
    const rowId = networkRowId(requestId, event?.redirectCount)
    const previous = rows.get(rowId)
    // The inspector delivers every network event here too; only a failure
    // carries `errorText`.
    if (!previous || typeof event?.errorText !== 'string') {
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

/** Subscribe to one BiDi event and read it off the inspector's socket by its
 *  method; the inspector's own callbacks lose the method, so a `responseStarted`
 *  reaches them looking like a `responseCompleted`. `alsoRead` names events
 *  the inspector already subscribed, read off the same listener without
 *  subscribing again. False when the inspector exposes no connection to
 *  subscribe on. */
async function onSocketEvent(
  inspector: NetworkInspector,
  method: string,
  handle: (params: unknown) => void,
  alsoRead: ReadonlyMap<string, (params: unknown) => void> = new Map()
): Promise<boolean> {
  const bidi = inspector.bidi
  if (typeof bidi?.subscribe !== 'function' || !bidi.socket?.on) {
    return false
  }
  await bidi.subscribe(method)
  const handlers = new Map(alsoRead).set(method, handle)
  bidi.socket.on('message', (raw) => {
    try {
      const frame = JSON.parse(String(raw)) as {
        method?: string
        params?: unknown
      }
      const handler =
        typeof frame.method === 'string'
          ? handlers.get(frame.method)
          : undefined
      handler?.(frame.params)
    } catch {
      /* a frame that is not JSON is not an event */
    }
  })
  return true
}

/** A failed fetch closes its row, or it would stay pending forever: through
 *  the inspector's own hook, or off the socket for an inspector without one. */
async function subscribeFetchErrors(
  inspector: NetworkInspector,
  rows: Map<string, NetworkRequest>,
  sinks: BidiHandlerSinks,
  log: BidiLogger,
  started: Map<string, StartedResponse>
): Promise<void> {
  const handle = (e: unknown) =>
    handleBidiFetchError(e, rows, sinks, log, started)
  if (typeof inspector.fetchError === 'function') {
    await inspector.fetchError(handle)
    return
  }
  await onSocketEvent(inspector, 'network.fetchError', handle)
}

/** The two failure subscriptions, each optional: the inspector is attached
 *  either way. Without `responseStarted` a request the browser answers and then
 *  cancels reads as status 0; without `fetchError` it stays pending. */
async function subscribeFailures(
  inspector: NetworkInspector,
  rows: Map<string, NetworkRequest>,
  sinks: BidiHandlerSinks,
  log: BidiLogger,
  signal: AbortSignal
): Promise<void> {
  const started = new Map<string, StartedResponse>()
  try {
    // A completed hop frees its answer. Read off the socket by method: the
    // inspector's own responseCompleted callback also receives responseStarted,
    // which would free an answer as it arrives.
    await onSocketEvent(
      inspector,
      'network.responseStarted',
      (e) => handleBidiResponseStarted(e, started, log),
      new Map([
        ['network.responseCompleted', (e) => forgetStartedResponse(e, started)]
      ])
    )
  } catch (err) {
    log(
      'warn',
      `BiDi network.responseStarted unavailable: ${errorMessage(err)}`
    )
  }
  if (signal.aborted) {
    return
  }
  try {
    await subscribeFetchErrors(inspector, rows, sinks, log, started)
  } catch (err) {
    log('warn', `BiDi network.fetchError unavailable: ${errorMessage(err)}`)
  }
}

/** Sinks that pass events on only once every subscription is in place, and never after an abandoned setup. */
function servingSinks(
  gate: SetupGate,
  signal: AbortSignal,
  sinks: BidiHandlerSinks
): BidiHandlerSinks {
  return {
    pushConsoleLog: whileServing(gate, signal, sinks.pushConsoleLog),
    pushNetworkRequest: whileServing(gate, signal, sinks.pushNetworkRequest),
    replaceNetworkRequest: (id, entry) => {
      if (gate.open && !signal.aborted) {
        sinks.replaceNetworkRequest(id, entry)
      }
    }
  }
}

export async function attachNetworkInspector(
  driver: unknown,
  factory: InspectorFactory,
  sinks: BidiHandlerSinks,
  log: BidiLogger,
  signal: AbortSignal = NEVER_ABORTED,
  pageBodies: PageBodies = new PageBodies()
): Promise<boolean> {
  try {
    const inspector = (await factory(driver)) as NetworkInspector
    const rows = new Map<string, NetworkRequest>()
    const gate: SetupGate = { open: false }
    const guarded = servingSinks(gate, signal, sinks)
    if (signal.aborted) {
      return false
    }
    await inspector.beforeRequestSent((e) =>
      handleBidiRequestSent(e, rows, guarded, log)
    )
    if (signal.aborted) {
      return false
    }
    await inspector.responseCompleted(
      onResponseCompleted(rows, guarded, log, pageBodies)
    )
    if (signal.aborted) {
      return false
    }
    await subscribeFailures(inspector, rows, guarded, log, signal)
    if (signal.aborted) {
      return false
    }
    gate.open = true
    log('info', '✓ BiDi NetworkInspector attached (request + response)')
    return true
  } catch (err) {
    log('warn', `BiDi NetworkInspector attach failed: ${errorMessage(err)}`)
    return false
  }
}
