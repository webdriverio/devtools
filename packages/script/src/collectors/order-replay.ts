import {
  ORDER_REPLAY_SETTLE_MS,
  REPLAY_ORDER_GLOBAL,
  replayPathKey,
  type OrderEvent,
  type OrderReplayResult,
  type OrderReplayStep
} from '@wdio/devtools-shared'

import {
  keepReal,
  ownCancelFrame,
  ownClearTimeout,
  ownSetTimeout,
  unwrapped
} from '../own-clock.js'

/** How long the page waits to see an answer or input released to it before it reports it missing. */
const SEEN_WITHIN_MS = 1500
const POLL_MS = 5
/** Body readers a page's handlers wait on after an answer; one still pending means the page has not settled. */
const BODY_READERS = [
  'arrayBuffer',
  'blob',
  'bytes',
  'formData',
  'json',
  'text'
] as const
/** How long past its due time a held timer or frame waits for the replay before it runs on its own: a command that
 *  itself waits on a page timer (an `executeAsync` around `setTimeout`) must not hang for want of a release. */
const HOLD_CEILING_MS = 5000
/** Timer and frame records no step asked for (one that fired on its own past its ceiling): the newest are kept. Answers
 *  and inputs are kept until their step reads them, however many a script's requests piled up. */
const MAX_TIMER_RECORDS = 256
/** Seeds `Math.random`, so each replay draws the same numbers. */
const RANDOM_SEED = 0x5eed

/** Set by an ordered replay's own preload script, registered ahead of the collector's (`orderReplayPreload`). */
export function replaysOrder(): boolean {
  return (
    // The global is set by a preload script, so the Window type does not declare it.
    (window as unknown as Record<string, unknown>)[REPLAY_ORDER_GLOBAL] === true
  )
}

const answerKey = (method: string, url: string, call: number) =>
  `${method.toUpperCase()} ${url} ${call}`

/** A small seeded generator (mulberry32): the same sequence each run. */
function seeded(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface HeldTimer {
  id: number
  run: () => void
  repeat: boolean
  /** When it would have run live, in ms from being set. */
  due: number
  /** The real timer that runs it anyway if the replay has not released it by `due + HOLD_CEILING_MS`. */
  fallback?: number
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => ownSetTimeout(resolve, ms))

/**
 * The page's side of an ordered replay: timers and animation frames are held until the replay fires them, the clock
 * moves only to each released event's recorded time, `Math.random` is seeded, and each step reports whether the page
 * saw the event and settled after it. The recorder keeps numbering what the page sees, as in a recorded run.
 */
export class OrderReplay {
  #timers = new Map<number, HeldTimer>()
  #timerMade = new Map<unknown, number>()
  #frames = new Map<number, HeldTimer>()
  #frameMade = new Map<unknown, number>()
  readonly #doc = Math.round(performance.timeOrigin)
  /** Where `Date` counts from: this document's start, then the recorded document's once a step names it. */
  #epoch = performance.timeOrigin
  #clock = 0
  /** Body reads started so far, and those still pending by their number: a step waits only for reads it caused. */
  #readsStarted = 0
  #pendingReads = new Set<number>()
  /** Where the event being released started counting reads from. */
  #readsMark = 0
  #answers = new Set<string>()
  /** The answers seen to each method and path (`replayPathKey`), in the order seen, for a recorded answer whose URL
   *  changed this run (a cache buster, a session id), as the replay matched its request by path. */
  #answersByPath = new Map<string, string[]>()
  /** Which answer the page saw stands for each recorded one a step named, and the answers so taken. */
  #claims = new Map<string, string>()
  #claimed = new Set<string>()
  #inputs = 0
  /** The page's own record of each event it saw, by what a step names it by, for the step to report back: answers and
   *  inputs, and timers and frames, kept apart so only the second are capped. */
  #records = new Map<string, OrderEvent>()
  #timerRecords = new Map<string, OrderEvent>()

  constructor() {
    this.#pinClock()
    this.#countBodyReads()
  }

  /** The page clock (`performance.now()`) the replay has moved to. */
  now(): number {
    return this.#clock
  }

  /** Holds a timer callback until the replay fires the event its place (`made`) names; the id is a real, unused one. */
  holdTimer(made: number, run: () => void, repeat: boolean, due = 0): number {
    const id = this.#reserveTimerId()
    this.#hold(this.#timers, this.#timerMade, made, { id, run, repeat, due })
    return id
  }

  /** Drops a held timer; false when the id is not one it holds. */
  clearTimer(id: unknown): boolean {
    return this.#forget(this.#timers, this.#timerMade, id)
  }

  holdFrame(made: number, run: () => void): number {
    const id = this.#reserveFrameId()
    this.#hold(this.#frames, this.#frameMade, made, {
      id,
      run,
      repeat: false,
      due: 0
    })
    return id
  }

  cancelFrame(id: unknown): boolean {
    return this.#forget(this.#frames, this.#frameMade, id)
  }

  #hold(
    held: Map<number, HeldTimer>,
    byId: Map<unknown, number>,
    made: number,
    entry: HeldTimer
  ): void {
    held.set(made, entry)
    byId.set(entry.id, made)
    this.#armFallback(held, byId, made, entry)
  }

  #armFallback(
    held: Map<number, HeldTimer>,
    byId: Map<unknown, number>,
    made: number,
    entry: HeldTimer
  ): void {
    entry.fallback = ownSetTimeout(
      () => {
        if (held.get(made) !== entry) {
          return
        }
        if (entry.repeat) {
          this.#armFallback(held, byId, made, entry)
        } else {
          this.#forget(held, byId, entry.id)
        }
        entry.run()
      },
      Math.max(0, entry.due) + HOLD_CEILING_MS
    )
  }

  #forget(
    held: Map<number, HeldTimer>,
    byId: Map<unknown, number>,
    id: unknown
  ): boolean {
    const made = byId.get(id)
    if (made === undefined) {
      return false
    }
    const entry = held.get(made)
    if (entry?.fallback !== undefined) {
      ownClearTimeout(entry.fallback)
    }
    held.delete(made)
    byId.delete(id)
    return true
  }

  /** The recorder numbered an event the page saw: an answer or input a step waits for, or a timer or frame it fired. */
  saw(event: OrderEvent): void {
    const key = this.#stepKey(event, this.#inputs)
    const records = this.#recordsOf(event)
    records.delete(key)
    records.set(key, event)
    if (records === this.#timerRecords && records.size > MAX_TIMER_RECORDS) {
      // A Map keeps insertion order, so its first key is the oldest record.
      records.delete(records.keys().next().value as string)
    }
    if (event.kind === 'input') {
      this.#inputs++
    } else if (event.kind === 'answer' || event.kind === 'answer-failed') {
      this.#answers.add(key)
      const path = replayPathKey(event.method ?? 'GET', event.url ?? '')
      const seen = this.#answersByPath.get(path) ?? []
      seen.push(key)
      this.#answersByPath.set(path, seen)
    }
  }

  /** The answer the page saw that stands for a recorded one: its own (same method, URL and call), else the first seen
   *  to its method and path that no other stands for, as the replay answered a request whose URL changed with the
   *  recorded call to its path. Once found it keeps standing for it; undefined until the page has seen one. */
  #answerFor(event: OrderEvent): string | undefined {
    const recorded = answerKey(
      event.method ?? 'GET',
      event.url ?? '',
      event.call ?? 0
    )
    const claimed = this.#claims.get(recorded)
    if (claimed) {
      return claimed
    }
    const found =
      this.#answers.has(recorded) && !this.#claimed.has(recorded)
        ? recorded
        : this.#answersByPath
            .get(replayPathKey(event.method ?? 'GET', event.url ?? ''))
            ?.find((key) => !this.#claimed.has(key))
    if (found) {
      this.#claims.set(recorded, found)
      this.#claimed.add(found)
    }
    return found
  }

  /** How a step names an event: an answer by its request and call, an input by its place, a timer or frame by `made`. */
  #stepKey(event: OrderEvent, nth: number): string {
    if (event.kind === 'input') {
      return `input ${nth}`
    }
    if (event.kind === 'answer' || event.kind === 'answer-failed') {
      return answerKey(event.method ?? 'GET', event.url ?? '', event.call ?? 0)
    }
    return `${event.kind} ${event.made ?? -1}`
  }

  /** One step the replay asks for; see `OrderReplayStep`. A step for another document does nothing. */
  async run({
    step,
    event,
    nth,
    doc,
    within
  }: OrderReplayStep): Promise<OrderReplayResult> {
    const own = this.#doc
    if ((doc !== undefined && doc !== own) || !event) {
      return { seen: false, settled: false, doc: own }
    }
    // A timer or frame not made yet leaves the clock alone: the replay may ask early, before the command that makes it.
    if (step === 'fire' && !this.#holds(event)) {
      return { seen: false, settled: false, doc: own }
    }
    this.#moveClock(event)
    // An answer's reads start once it is given, between its `expect` and its `settle`, so they count from `expect`.
    if (step !== 'settle') {
      this.#readsMark = this.#readsStarted
    }
    if (step === 'expect') {
      return { seen: true, settled: true, doc: own }
    }
    const seen =
      step === 'fire'
        ? await this.#fire(event)
        : await this.#seen(event, nth ?? 0, within ?? SEEN_WITHIN_MS)
    // Read before settling: a repeating timer's fallback may fire again meanwhile and replace its record.
    const key = this.#isAnswer(event)
      ? (this.#answerFor(event) ?? this.#stepKey(event, 0))
      : this.#stepKey(event, nth ?? 0)
    const records = this.#recordsOf(event)
    const record = seen ? records.get(key) : undefined
    records.delete(key)
    const settled = seen ? await this.#settle(this.#readsMark) : false
    return {
      seen,
      settled,
      doc: own,
      // Effects only with the page's record, an empty list included: without one there is nothing to compare.
      ...(record?.dom ? { dom: record.dom } : {}),
      ...(record ? { effects: record.effects ?? [] } : {})
    }
  }

  #isAnswer(event: OrderEvent): boolean {
    return event.kind === 'answer' || event.kind === 'answer-failed'
  }

  #recordsOf(event: OrderEvent): Map<string, OrderEvent> {
    return event.kind === 'timer' || event.kind === 'frame'
      ? this.#timerRecords
      : this.#records
  }

  #holds(event: OrderEvent): boolean {
    return (event.kind === 'frame' ? this.#frames : this.#timers).has(
      event.made ?? -1
    )
  }

  #moveClock(event: OrderEvent): void {
    if (Number.isFinite(event.t) && event.t > this.#clock) {
      this.#clock = event.t
    }
    // The recorded document's start: Date then reads what the recorded page read at the same event.
    if (Number.isFinite(event.doc) && event.doc > 0) {
      this.#epoch = event.doc
    }
  }

  async #fire(event: OrderEvent): Promise<boolean> {
    const held =
      event.kind === 'frame'
        ? this.#frames.get(event.made ?? -1)
        : this.#timers.get(event.made ?? -1)
    if (!held) {
      return false
    }
    if (event.kind === 'frame') {
      this.cancelFrame(held.id)
    } else if (held.repeat) {
      ownClearTimeout(held.fallback)
      this.#armFallback(this.#timers, this.#timerMade, event.made ?? -1, held)
    } else {
      this.clearTimer(held.id)
    }
    // In a task of its own, as a timer runs, so the microtasks it queues run before the settle check.
    await new Promise<void>((resolve) =>
      ownSetTimeout(() => {
        try {
          held.run()
        } finally {
          resolve()
        }
      }, 0)
    )
    return true
  }

  async #seen(
    event: OrderEvent,
    nth: number,
    within: number
  ): Promise<boolean> {
    const saw = () =>
      event.kind === 'input'
        ? this.#inputs > nth
        : this.#answerFor(event) !== undefined
    const deadline = this.#realNow() + within
    while (!saw()) {
      if (this.#realNow() > deadline) {
        return false
      }
      await sleep(POLL_MS)
    }
    return true
  }

  /** Settled: a task has passed with no body read pending that started since `readsBefore`, so the handlers chained on
   *  the event have run. A read started earlier (a stream the page keeps open) is not this event's. */
  async #settle(readsBefore: number): Promise<boolean> {
    const deadline = this.#realNow() + ORDER_REPLAY_SETTLE_MS
    const pending = () =>
      [...this.#pendingReads].some((read) => read >= readsBefore)
    await sleep(0)
    while (pending()) {
      if (this.#realNow() > deadline) {
        return false
      }
      await sleep(0)
    }
    await sleep(0)
    return true
  }

  #realNow(): number {
    return unwrapped(performance.now).call(performance)
  }

  #reserveTimerId(): number {
    // An id the browser handed out and will not hand out again in this document.
    const id = ownSetTimeout(() => {}, 0)
    ownClearTimeout(id)
    return id
  }

  #reserveFrameId(): number {
    const real = unwrapped(window.requestAnimationFrame)
    const id = real.call(window, () => {})
    ownCancelFrame(id)
    return id
  }

  #pinClock(): void {
    const realPerformanceNow = performance.now
    const realDate = Date
    const pinnedNow = () => this.#clock
    performance.now = keepReal(pinnedNow, realPerformanceNow)
    const pinnedEpoch = () => Math.floor(this.#epoch + this.#clock)
    // Called with `new`: a Date at the pinned time, or the date asked for; called plainly: its string, as Date() is.
    function PinnedDate(this: unknown, ...args: unknown[]) {
      if (!new.target) {
        return new realDate(pinnedEpoch()).toString()
      }
      return Reflect.construct(
        realDate,
        args.length > 0 ? args : [pinnedEpoch()],
        new.target
      )
    }
    PinnedDate.prototype = realDate.prototype
    Object.setPrototypeOf(PinnedDate, realDate)
    Object.defineProperty(PinnedDate, 'now', {
      value: keepReal(pinnedEpoch, realDate.now),
      writable: true,
      configurable: true
    })
    // A plain function standing in for the Date class: callable and constructible as Date is, which TS cannot express.
    window.Date = PinnedDate as unknown as DateConstructor
    Math.random = keepReal(seeded(RANDOM_SEED), Math.random)
  }

  #countBodyReads(): void {
    const proto = typeof Response === 'function' ? Response.prototype : null
    if (!proto) {
      return
    }
    const self = this
    for (const name of BODY_READERS) {
      // Read by name: Response.prototype has no index signature.
      const real = (proto as unknown as Record<string, unknown>)[name]
      if (typeof real !== 'function') {
        continue
      }
      Object.defineProperty(proto, name, {
        configurable: true,
        writable: true,
        value: function (this: Response, ...args: unknown[]) {
          const read = self.#readsStarted++
          self.#pendingReads.add(read)
          const done = () => {
            self.#pendingReads.delete(read)
          }
          const reading = (real as (...a: unknown[]) => Promise<unknown>).apply(
            this,
            args
          )
          reading.then(done, done)
          return reading
        }
      })
    }
  }
}
