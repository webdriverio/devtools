import { FNV1A_OFFSET, fnv1aStep } from './fnv1a.js'
import { replayRequestKey } from './replay-guard.js'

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
  /** A timer's or frame's place in the order its document made them (0 for the first), which a replay finds it by:
   *  the browser's ids are shared with every other timer the page and its tools set. */
  made?: number
  /** An input event's type (`click`, `keydown`, `input`, `change`, `submit`) and a short description of its target. */
  input?: string
  target?: string
  /** What the page looked like just before it saw the event (`orderDomHash`): the state the events before it left. Not
   *  taken for an animation frame, which can come every 16 ms; the next other event or command covers it. */
  dom?: string
  /** What the page did since the event before it in its document (`OrderEffect` descriptions, in order): the requests
   *  it made and the timers and frames it asked for or cleared. Absent when it did none of those. */
  effects?: string[]
}

/** A request effect as the page records it: `request METHOD url`. */
const REQUEST_EFFECT = /^request (\S+) (.+)$/

/** Whether the replay's page did what the recording's did at one place in its effects: the same effect, the same
 *  request (method and URL without its fragment, which a browser never sends), or a request the replay matched to the
 *  recorded one (`standsFor`, by `replayRequestKey`s), as it does a request whose query changed this run (a cache
 *  buster, a session id). Two recorded requests made in another order are not the same. */
export function sameOrderEffect(
  recorded: string | undefined,
  replayed: string | undefined,
  standsFor: (replayed: string, recorded: string) => boolean
): boolean {
  if (recorded === replayed) {
    return true
  }
  const was = recorded === undefined ? null : REQUEST_EFFECT.exec(recorded)
  const now = replayed === undefined ? null : REQUEST_EFFECT.exec(replayed)
  if (!was || !now) {
    return false
  }
  const recordedKey = replayRequestKey(was[1], was[2])
  const replayedKey = replayRequestKey(now[1], now[2])
  return replayedKey === recordedKey || standsFor(replayedKey, recordedKey)
}

/** Effects kept per event: a page busier than this between two events is compared on the first ones and their count. */
export const MAX_ORDER_EFFECTS = 32

/** Where a command fell in its page's order: after the event numbered `seq` of document `doc` (0: before any). */
export interface PageSeq {
  doc: number
  seq: number
  /** What the page looked like when the command was placed (`orderDomHash`); a replay compares it. */
  dom?: string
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

type JsonTypeOf<V> = V extends string[]
  ? 'string[]'
  : V extends string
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
  made: 'number',
  input: 'string',
  target: 'string',
  dom: 'string',
  effects: 'string[]'
}

/** Whether a field read back from a trace has the type `OPTIONAL_FIELD_TYPES` names for it. */
function hasFieldType(value: unknown, type: string): boolean {
  return type === 'string[]'
    ? Array.isArray(value) && value.every((item) => typeof item === 'string')
    : typeof value === type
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
        candidate[field] === undefined || hasFieldType(candidate[field], type)
    )
  )
}

/** When an event happened on the epoch: its document's start plus its page-clock time. On the browser's machine clock,
 *  as page timestamps are, so it slices alongside mutations rather than with runner-clock commands on a skewed grid. */
export function orderEventTime(event: Pick<OrderEvent, 'doc' | 't'>): number {
  return event.doc + event.t
}

/** A recorded test command and where it fell in its page's order. */
export interface OrderedCommand {
  command: string
  pageSeq: PageSeq
  /** Where the page was when a command that waited on it returned (`CommandLog.pageSeqEnd`): what the replay releases
   *  while it waits ends there, rather than at the next command's place. */
  until?: PageSeq
  /** The test that ran it (`CommandLog.testUid`): a preserved suite holds several tests' commands, and a test's report
   *  covers only its own. */
  test?: string
}

/** What an ordered replay follows: the events the preserved test's pages saw and its commands, in recorded order. */
export interface ReplayOrder {
  events: OrderEvent[]
  commands: OrderedCommand[]
}

/** How long a replayed event's handlers may keep reading bodies before the page reports it unsettled. */
export const ORDER_REPLAY_SETTLE_MS = 2000

/** Whether a run recorded an order a replay can follow: page events, and at least one command placed among them (a
 *  null place is none, as the backend's `replayOrder` reads it).
 *  Without a placed command, a replay would hold every recorded request with no turn to release it on. */
export function replaysInOrder(run: {
  orderEvents?: readonly OrderEvent[]
  commands: readonly { pageSeq?: PageSeq | null }[]
}): boolean {
  return (
    (run.orderEvents?.length ?? 0) > 0 &&
    run.commands.some(
      (command) => command.pageSeq !== undefined && command.pageSeq !== null
    )
  )
}

/** The global a replaying session's own preload script sets, ahead of the collector, to switch its recorder to replay. */
export const REPLAY_ORDER_GLOBAL = '__wdioReplayOrder'

/** The preload script an ordered replay registers before the collector's, and removes at the end of its run. Only the
 *  top frame replays in order; a frame inside it keeps its own clock and timers. */
export function orderReplayPreload(): string {
  return `() => { if (window === window.top) { window.${REPLAY_ORDER_GLOBAL} = true } }`
}

/**
 * One step of an ordered replay, run in the page:
 * - `expect`: an answer is about to be released; the page's clock moves to the event's time.
 * - `fire`: run the held timer or frame callback the event names, then wait for the page to settle.
 * - `settle`: wait until the page has seen the event (an answer, an input) and no handler is still reading a body.
 * - `state`: report what the page looks like now (`dom`), for a replay to compare before a command.
 */
export interface OrderReplayStep {
  step: 'expect' | 'fire' | 'settle' | 'state'
  /** The event the step releases; a `state` step reads the page as it is and takes none. */
  event?: OrderEvent
  /** For an input: which input of its document it is, 0 for the first. */
  nth?: number
  /** The replay's own document the step is for (its `doc` as the page reports it); a page in another does nothing. */
  doc?: number
  /** How long the page waits to see the event, in ms; its own bound when absent. A check for an event that may never
   *  come (an input a pointer move did not cause) passes a short one. */
  within?: number
}

/** The page's report of a step: whether it saw the event, whether it settled within its bound, and which document it
 *  is (its `performance.timeOrigin` in whole ms), so the replay can tell when the page it was replaying has gone. */
export interface OrderReplayResult {
  seen: boolean
  settled: boolean
  doc: number
  /** The page's own record of the event it saw (its `dom` and `effects`), or for a `state` step the page now (`dom`). */
  dom?: string
  effects?: string[]
}

/** The page call each replay step makes: the collector's answer, or null when no replaying collector is there. */
export const ORDER_REPLAY_EXPRESSION =
  'return window.wdioTraceCollector && window.wdioTraceCollector.orderReplay ? window.wdioTraceCollector.orderReplay(arguments[0]) : null'

/** Whether a page call answered with an `OrderReplayResult`; the page is untrusted, so its answer is checked. */
export function isOrderReplayResult(
  value: unknown
): value is OrderReplayResult {
  const candidate = value as Partial<OrderReplayResult> | null
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof candidate.seen === 'boolean' &&
    typeof candidate.settled === 'boolean' &&
    Number.isFinite(candidate.doc) &&
    (candidate.dom === undefined || typeof candidate.dom === 'string') &&
    (candidate.effects === undefined ||
      (Array.isArray(candidate.effects) &&
        candidate.effects.every((effect) => typeof effect === 'string')))
  )
}

/** Where an event falls in a run: documents in the order they started, then the event's place in its document. */
export function compareOrderPlace(a: PageSeq, b: PageSeq): number {
  return a.doc === b.doc ? a.seq - b.seq : a.doc - b.doc
}

/**
 * A hash of what a page shows, for a replay to compare with its recording: FNV-1a over the document's markup,
 * without the ref attribute (`refAttr`) the collector stamps, whose numbers depend on when it ran. Over UTF-16 code
 * units rather than UTF-8 bytes: only equality between two runs matters, and a large page skips an encoding pass.
 */
export function orderDomHash(markup: string, refAttr: string): string {
  const text = markup
    .split(` ${refAttr}="`)
    .map((part, index) =>
      index === 0 ? part : part.slice(part.indexOf('"') + 1)
    )
    .join('')
  let hash = FNV1A_OFFSET
  for (let i = 0; i < text.length; i++) {
    hash = fnv1aStep(hash, text.charCodeAt(i))
  }
  return `${hash.toString(16).padStart(8, '0')}:${text.length}`
}

/** Which check found a replay off its recording: what the page looked like, what it did, or an event it never saw. */
export const REPLAY_DIVERGENCE_CHECKS = ['dom', 'effects', 'event'] as const
export type ReplayDivergenceCheck = (typeof REPLAY_DIVERGENCE_CHECKS)[number]

/** Where a replay left its recording. */
export interface ReplayDivergence {
  check: ReplayDivergenceCheck
  /** What differed and where, in a sentence: "The page after answer GET /user differs from the recording". */
  message: string
}

/** Whether a run recorded what its pages looked like, which an ordered replay compares with the replay's: an order to
 *  replay, with page footprints (`OrderEvent.dom`). A recording made before those were recorded has none. */
export function checksPages(run: {
  orderEvents?: readonly OrderEvent[]
  commands: readonly { pageSeq?: PageSeq }[]
}): boolean {
  return (
    replaysInOrder(run) &&
    (run.orderEvents ?? []).some((event) => event.dom !== undefined)
  )
}

const DIVERGENCE_CHECKS: ReadonlySet<string> = new Set(REPLAY_DIVERGENCE_CHECKS)

/** Whether a value is a `ReplayDivergence`: it crosses the socket untyped, so it is checked, not cast. */
export function isReplayDivergence(value: unknown): value is ReplayDivergence {
  const candidate = value as Partial<ReplayDivergence> | null
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof candidate.message === 'string' &&
    typeof candidate.check === 'string' &&
    DIVERGENCE_CHECKS.has(candidate.check)
  )
}
