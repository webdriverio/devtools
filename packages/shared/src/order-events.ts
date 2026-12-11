/**
 * Ordered recording (`recordOrder`): the order in which a page saw the events that move it forward, and where each test
 * command fell in that order, kept so a rerun can release the same events in the same order.
 */

/** The global an adapter declares ahead of the collector bundle when `recordOrder` is on. */
export const RECORD_ORDER_GLOBAL = '__wdioRecordOrder'

/**
 * - `answer` / `answer-failed`: a fetch or XHR the page made was answered or failed, as page code saw it.
 * - `timer`: a `setTimeout` or `setInterval` callback ran.
 * - `frame`: a `requestAnimationFrame` callback ran.
 * - `input`: an input event (click, key, value change, submit) reached the page.
 */
export const ORDER_EVENT_KINDS = [
  'answer',
  'answer-failed',
  'timer',
  'frame',
  'input'
] as const

export type OrderEventKind = (typeof ORDER_EVENT_KINDS)[number]

/** One event a page saw, numbered in the order it saw them. */
export interface OrderEvent {
  /** The document it happened in, as its `performance.timeOrigin` in whole ms: every page load starts a new sequence. */
  doc: number
  /** Its place in the document's sequence, from 1. */
  seq: number
  /** When, on the document's `performance.now()` clock. */
  t: number
  kind: OrderEventKind
  /** An answer's request: method, URL, and which call to that method and URL it was (0 for the first). */
  method?: string
  url?: string
  call?: number
  /** A timer's id as the page got it, its delay in ms, and whether it repeats (`setInterval`). */
  timer?: number
  delay?: number
  repeat?: boolean
  /** An input event's type (`click`, `keydown`, `input`, `change`, `submit`) and a short description of its target. */
  input?: string
  target?: string
}

/** Where a command fell in its page's order: after the event numbered `seq` of document `doc` (0: before any). */
export interface PageSeq {
  doc: number
  seq: number
}

/** The declaration put ahead of the collector source when `recordOrder` is on. */
export function orderRecordingPrelude(): string {
  return `var ${RECORD_ORDER_GLOBAL} = true;\n`
}

/** The page call an adapter makes before a command to place it: the collector's current `{doc, seq}`, or null. */
export const ORDER_MARK_EXPRESSION =
  'return window.wdioTraceCollector && window.wdioTraceCollector.orderMark ? window.wdioTraceCollector.orderMark() : null'

/** Whether a page call answered with a `PageSeq`: the page is untrusted input, so its answer is checked, not cast. */
export function isPageSeq(value: unknown): value is PageSeq {
  const candidate = value as Partial<PageSeq> | null
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    Number.isFinite(candidate.doc) &&
    Number.isInteger(candidate.seq) &&
    (candidate.seq ?? -1) >= 0
  )
}

const ORDER_EVENT_KIND_SET: ReadonlySet<string> = new Set(ORDER_EVENT_KINDS)

type JsonTypeOf<V> = V extends string
  ? 'string'
  : V extends number
    ? 'number'
    : V extends boolean
      ? 'boolean'
      : never

/** Every optional `OrderEvent` field and the `typeof` it must have: a new field fails typecheck until it is listed here. */
const OPTIONAL_FIELD_TYPES: {
  [
    K in keyof OrderEvent as object extends Pick<OrderEvent, K> ? K : never
  ]-?: JsonTypeOf<NonNullable<OrderEvent[K]>>
} = {
  method: 'string',
  url: 'string',
  call: 'number',
  timer: 'number',
  delay: 'number',
  repeat: 'boolean',
  input: 'string',
  target: 'string'
}

/** Whether a value read back from a trace is an `OrderEvent`: a trace zip is untrusted input, so each line is checked, not cast. */
export function isOrderEvent(value: unknown): value is OrderEvent {
  const candidate = value as Record<string, unknown> | null
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    Number.isFinite(candidate.doc) &&
    Number.isInteger(candidate.seq) &&
    (candidate.seq as number) >= 1 &&
    Number.isFinite(candidate.t) &&
    typeof candidate.kind === 'string' &&
    ORDER_EVENT_KIND_SET.has(candidate.kind) &&
    Object.entries(OPTIONAL_FIELD_TYPES).every(
      ([field, type]) =>
        candidate[field] === undefined || typeof candidate[field] === type
    )
  )
}

/** When an event happened on the epoch: its document's start plus its page-clock time. On the browser's machine clock,
 *  as page timestamps are, so it slices alongside mutations rather than with runner-clock commands on a skewed grid. */
export function orderEventTime(event: Pick<OrderEvent, 'doc' | 't'>): number {
  return event.doc + event.t
}
