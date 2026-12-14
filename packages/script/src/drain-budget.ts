import {
  TRACE_DRAIN_MAX_BYTES,
  TRACE_ITEM_MAX_BYTES,
  type OrderEvent
} from '@wdio/devtools-shared'

/** The buffered trace data a drain hands back, listed in the order a budget fills it. */
export interface TraceDataLists {
  errors: string[]
  traceLogs: string[]
  mutations: TraceMutation[]
  networkRequests: NetworkRequest[]
  consoleLogs: ConsoleLogs[]
  /** With `recordOrder`; empty otherwise. */
  orderEvents: OrderEvent[]
}

export interface BudgetedDrain {
  sent: TraceDataLists
  held: TraceDataLists
  heldCount: number
  /** UTF-8 bytes of what is sent. */
  bytes: number
}

export interface DrainLimits {
  /** Bytes one drain returns; an item over it goes alone. */
  drain: number
  /** Bytes one item may have before it is shrunk. */
  item: number
}

const DEFAULT_LIMITS: DrainLimits = {
  drain: TRACE_DRAIN_MAX_BYTES,
  item: TRACE_ITEM_MAX_BYTES
}

/** Characters of a cut string kept, so the log still says what it was. */
const CUT_PREVIEW_CHARS = 2000

const encoder = new TextEncoder()

export function emptyTraceData(): TraceDataLists {
  return {
    errors: [],
    traceLogs: [],
    mutations: [],
    networkRequests: [],
    consoleLogs: [],
    orderEvents: []
  }
}

export function joinTraceData(
  first: TraceDataLists,
  then: TraceDataLists
): TraceDataLists {
  return {
    errors: [...first.errors, ...then.errors],
    traceLogs: [...first.traceLogs, ...then.traceLogs],
    mutations: [...first.mutations, ...then.mutations],
    networkRequests: [...first.networkRequests, ...then.networkRequests],
    consoleLogs: [...first.consoleLogs, ...then.consoleLogs],
    orderEvents: [...first.orderEvents, ...then.orderEvents]
  }
}

/** UTF-8 bytes of a value as JSON; 0 when it cannot be serialised, which the driver's reply then reports as before. */
export function jsonBytes(value: unknown): number {
  let json: string | undefined
  try {
    json = JSON.stringify(value)
  } catch {
    return 0
  }
  return json === undefined ? 0 : encoder.encode(json).byteLength
}

function megabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1)
}

function overLimit(what: string, bytes: number, limit: number): string {
  return `${what} of ${megabytes(bytes)} MB, over the ${megabytes(limit)} MB one trace item may carry`
}

type Shrink<T> = (item: T, limit: number) => T

interface Fill {
  bytes: number
  limits: DrainLimits
}

/** Takes items in order while they fit, shrinking one over the item limit; the rest wait for the next drain. */
function fill<T>(items: T[], shrink: Shrink<T>, state: Fill): [T[], T[]] {
  const sent: T[] = []
  let i = 0
  for (; i < items.length; i++) {
    let item = items[i]
    let size = jsonBytes(item)
    if (size > state.limits.item) {
      item = shrink(item, state.limits.item)
      size = jsonBytes(item)
    }
    // The first item always goes, so every drain moves the backlog on.
    if (state.bytes > 0 && state.bytes + size > state.limits.drain) {
      break
    }
    state.bytes += size
    sent.push(item)
  }
  return [sent, items.slice(i)]
}

const cutString: Shrink<string> = (text, limit) =>
  `${text.slice(0, CUT_PREVIEW_CHARS)}… [${overLimit('text', jsonBytes(text), limit)}]`

function bodyNote(body: string | undefined, limit: number): string | undefined {
  const bytes = jsonBytes(body)
  return bytes > limit / 2
    ? `[body left out: ${overLimit('body', bytes, limit)}]`
    : body
}

const withoutBodies: Shrink<NetworkRequest> = (row, limit) => ({
  ...row,
  requestBody: bodyNote(row.requestBody, limit),
  responseBody: bodyNote(row.responseBody, limit),
  children: row.children?.map((child) => withoutBodies(child, limit))
})

const withoutArgs: Shrink<ConsoleLogs> = (entry, limit) => ({
  ...entry,
  args: [
    `[arguments left out: ${overLimit('console entry', jsonBytes(entry), limit)}]`
  ]
})

// A DOM change cannot be cut without breaking the replay; one that large goes alone.
const wholeMutation: Shrink<TraceMutation> = (mutation) => mutation

// An order event is a few fields; cutting one would lose its place in the order.
const wholeOrderEvent: Shrink<OrderEvent> = (event) => event

/** Splits buffered trace data into what one drain returns and what waits for the next. */
export function takeWithinBudget(
  lists: TraceDataLists,
  limits: DrainLimits = DEFAULT_LIMITS
): BudgetedDrain {
  const state: Fill = { bytes: 0, limits }
  const [errors, heldErrors] = fill(lists.errors, cutString, state)
  const [traceLogs, heldLogs] = fill(lists.traceLogs, cutString, state)
  const [mutations, heldMutations] = fill(lists.mutations, wholeMutation, state)
  const [networkRequests, heldRequests] = fill(
    lists.networkRequests,
    withoutBodies,
    state
  )
  const [consoleLogs, heldConsole] = fill(lists.consoleLogs, withoutArgs, state)
  const [orderEvents, heldOrder] = fill(
    lists.orderEvents,
    wholeOrderEvent,
    state
  )
  const held: TraceDataLists = {
    errors: heldErrors,
    traceLogs: heldLogs,
    mutations: heldMutations,
    networkRequests: heldRequests,
    consoleLogs: heldConsole,
    orderEvents: heldOrder
  }
  return {
    sent: {
      errors,
      traceLogs,
      mutations,
      networkRequests,
      consoleLogs,
      orderEvents
    },
    held,
    heldCount: Object.values(held).reduce((n, list) => n + list.length, 0),
    bytes: state.bytes
  }
}
