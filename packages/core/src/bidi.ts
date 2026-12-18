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
import { BidiNetworkEvents } from './bidi-network-events.js'
import { errorMessage } from './error.js'
import { PageBodies } from './page-bodies.js'
import type { ReplayedRequests } from './replayed-requests.js'

export { arrayHeadersToObject }

/** Generic sinks the BiDi handlers push into; {@link buildBidiSinks} wires them to a capturer. */
export interface BidiHandlerSinks {
  pushConsoleLog: (entry: ConsoleLog) => void
  /** Runs before a console-API entry is pushed, with its browser time; an uncaught exception, which the page's collector never lists, does not run it. */
  noteConsoleEntry?: (timestamp: number) => void
  pushNetworkRequest: (entry: NetworkRequest) => void
  replaceNetworkRequest: (id: string, entry: NetworkRequest) => void
}

/** The capturer state BiDi events land in; `bidiConsoleSince` and `bidiNetworkObserved` are the evidence latches that gate the page's own console and rows. */
export interface BidiSinkTarget {
  consoleLogs: ConsoleLog[]
  /** Upserts by id, so a row the page's patch also reported keeps that row's bodies. */
  recordNetworkRequests(reqs: NetworkRequest[]): void
  sendUpstream(event: string, data: unknown): void
  bidiConsoleSince?: number
  bidiNetworkObserved: boolean
  /** The requests a replayed rerun answered from the recording; their rows are marked `replayed`. */
  replayedRequests?: ReplayedRequests
}

// Every BiDi row passes here, its id the hop's `networkRowId`, so a row closed or re-listed with its page body keeps the mark.
const marked = (target: BidiSinkTarget, id: string, entry: NetworkRequest) =>
  target.replayedRequests?.mark(id, entry) ?? entry

/** Route BiDi events into the target's arrays and upstream. */
export function buildBidiSinks(target: BidiSinkTarget): BidiHandlerSinks {
  return {
    pushConsoleLog: (entry) => {
      target.consoleLogs.push(entry)
      target.sendUpstream('consoleLogs', [entry])
    },
    noteConsoleEntry: (timestamp) => {
      target.bidiConsoleSince ??= timestamp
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

/** A BiDi `script.RemoteValue` as the plain value the page logged, sendable as JSON: a bigint as a string, and a value BiDi does not serialize (a node, a function, a repeat of an object already listed) as its type in brackets. */
export function fromRemoteValue(remote: unknown): unknown {
  const { type, value } = (remote ?? {}) as { type?: string; value?: unknown }
  switch (type) {
    case 'undefined':
      return undefined
    case 'null':
      return null
    case 'number':
      return Number(value)
    case 'bigint':
      return `${String(value)}n`
    case 'string':
    case 'boolean':
    case 'date':
      return value
    case 'regexp': {
      const { pattern, flags = '' } = value as {
        pattern: string
        flags?: string
      }
      return `/${pattern}/${flags}`
    }
  }
  if (!Array.isArray(value)) {
    return `[${type ?? 'unknown'}]`
  }
  if (type === 'array' || type === 'set') {
    return value.map(fromRemoteValue)
  }
  return Object.fromEntries(
    (value as [unknown, unknown][]).map(([key, item]) => [
      typeof key === 'string' ? key : String(fromRemoteValue(key)),
      fromRemoteValue(item)
    ])
  )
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
    /** selenium-webdriver's `ConsoleLogEntry` name for the browser's time. */
    timeStamp?: number
    args?: unknown[]
  }
  try {
    const level = (entry?.level ?? entry?.type ?? 'info').toString()
    const text = entry?.text ?? entry?.message ?? ''
    const timestamp = Number(entry?.timestamp ?? entry?.timeStamp) || Date.now()
    sinks.noteConsoleEntry?.(timestamp)
    sinks.pushConsoleLog({
      timestamp,
      type: chromeLogLevelToLogLevel(level) as LogLevel,
      // BiDi's text flattens an object to "Object(2)"; its args keep the values.
      args: Array.isArray(entry?.args)
        ? entry.args.map(fromRemoteValue)
        : [text],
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
  events: BidiNetworkEvents
): Promise<void> {
  const handle = (e: unknown) => events.fetchError(e)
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
  events: BidiNetworkEvents,
  log: BidiLogger,
  signal: AbortSignal
): Promise<void> {
  try {
    // A completed hop frees its answer. Read off the socket by method: the
    // inspector's own responseCompleted callback also receives responseStarted,
    // which would free an answer as it arrives.
    await onSocketEvent(
      inspector,
      'network.responseStarted',
      (e) => events.responseStarted(e),
      new Map([['network.responseCompleted', (e) => events.forgetStarted(e)]])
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
    await subscribeFetchErrors(inspector, events)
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
    const gate: SetupGate = { open: false }
    const events = new BidiNetworkEvents(
      servingSinks(gate, signal, sinks),
      log,
      pageBodies
    )
    if (signal.aborted) {
      return false
    }
    await inspector.beforeRequestSent((e) => events.requestSent(e))
    if (signal.aborted) {
      return false
    }
    await inspector.responseCompleted((e) => events.closeAnswered(e))
    if (signal.aborted) {
      return false
    }
    await subscribeFailures(inspector, events, log, signal)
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
