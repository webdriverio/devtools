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

/** Hands each network event to the reader of its method, off one socket listener. The inspector's own callbacks lose the
 *  method, so a `responseStarted` reaches them looking like a `responseCompleted`; they drop what selenium's typed
 *  request leaves out (its destination), and each parses every frame again. */
function readSocket(
  socket: { on: (event: 'message', listener: (raw: unknown) => void) => void },
  readers: Record<string, (params: unknown) => void>
): void {
  const byMethod = new Map(Object.entries(readers))
  socket.on('message', (raw) => {
    try {
      const { method, params } = JSON.parse(String(raw)) as {
        method?: string
        params?: unknown
      }
      byMethod.get(method ?? '')?.(params)
    } catch {
      /* a frame that is not JSON is not an event */
    }
  })
}

/** The two failure subscriptions, each optional: the inspector is attached
 *  either way. Without `responseStarted` a request the browser answers and then
 *  cancels reads as status 0; without `fetchError` it stays pending. */
async function subscribeFailures(
  bidi: NonNullable<NetworkInspector['bidi']>,
  log: BidiLogger,
  signal: AbortSignal
): Promise<void> {
  for (const event of ['network.responseStarted', 'network.fetchError']) {
    if (signal.aborted) {
      return
    }
    try {
      await bidi.subscribe(event)
    } catch (err) {
      log('warn', `BiDi ${event} unavailable: ${errorMessage(err)}`)
    }
  }
}

async function subscribeOnSocket(
  bidi: NonNullable<NetworkInspector['bidi']>,
  events: BidiNetworkEvents,
  log: BidiLogger,
  signal: AbortSignal
): Promise<void> {
  readSocket(bidi.socket!, {
    'network.beforeRequestSent': (e) => events.requestSent(e),
    'network.responseStarted': (e) => events.responseStarted(e),
    'network.responseCompleted': (e) => events.responseCompleted(e),
    'network.fetchError': (e) => events.fetchError(e)
  })
  await bidi.subscribe([
    'network.beforeRequestSent',
    'network.responseCompleted'
  ])
  await subscribeFailures(bidi, log, signal)
}

/** For an inspector that exposes no connection to subscribe on. */
async function subscribeByCallback(
  inspector: NetworkInspector,
  events: BidiNetworkEvents,
  signal: AbortSignal
): Promise<void> {
  await inspector.beforeRequestSent((e) => events.requestSent(e))
  if (signal.aborted) {
    return
  }
  await inspector.responseCompleted((e) => events.responseCompleted(e))
  if (!signal.aborted) {
    await inspector.fetchError?.((e) => events.fetchError(e))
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
    const { bidi } = inspector
    if (typeof bidi?.subscribe === 'function' && bidi.socket?.on) {
      await subscribeOnSocket(bidi, events, log, signal)
    } else {
      await subscribeByCallback(inspector, events, signal)
    }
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
