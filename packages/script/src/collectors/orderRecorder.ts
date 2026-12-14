import { keepReal, pageNow } from '../own-clock.js'
import { PageFootprint } from './order-footprint.js'
import type { OrderReplay } from './order-replay.js'
import {
  type OrderEvent,
  type OrderEventKind,
  type OrderReplayResult,
  type OrderReplayStep,
  type PageSeq
} from '@wdio/devtools-shared'

// Declared by the adapter ahead of this bundle (shared `orderRecordingPrelude`, `RECORD_ORDER_GLOBAL`) when `recordOrder` is on.
declare const __wdioRecordOrder: boolean | undefined

/** Input events that move a page forward; others (pointermove, scroll) fire too often to order by and replay. */
const ORDERED_INPUTS = ['click', 'keydown', 'input', 'change', 'submit']

/** Characters of a target description kept: enough to tell elements apart. */
const MAX_TARGET_CHARS = 80

export function recordsOrder(): boolean {
  return typeof __wdioRecordOrder === 'boolean' && __wdioRecordOrder
}

/** The document every event of this collector belongs to: its navigation start in whole ms. */
function documentId(): number {
  const origin = performance?.timeOrigin
  return typeof origin === 'number' && Number.isFinite(origin)
    ? Math.round(origin)
    : 0
}

/** A request URL as the browser sends it, resolved against the document's base (`<base href>` included) the moment
 *  the request is made: the page may write it relative (`user`), a replay matches it absolute. */
function absoluteUrl(url: string): string {
  try {
    return new URL(url, document.baseURI).href
  } catch {
    return url
  }
}

/** A request's identity for its answer: its absolute URL and which call to that method and URL it was. */
export interface OrderedCall {
  url: string
  call: number
}

function describeTarget(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) {
    return undefined
  }
  const id = target.id ? `#${target.id}` : ''
  const name = target.getAttribute('name')
  const described = `${target.tagName.toLowerCase()}${id}${name ? `[name="${name}"]` : ''}`
  return described.slice(0, MAX_TARGET_CHARS)
}

type Callback = (...args: unknown[]) => unknown

/** The delay to record: a number or numeric string as the browser reads it, anything else 0. Only primitives are read, so recording never runs page code (an object's `valueOf`). */
function timerDelay(delay: unknown): number {
  const ms =
    typeof delay === 'number' || typeof delay === 'string' ? Number(delay) : 0
  return Number.isFinite(ms) && ms > 0 ? ms : 0
}

/** `setTimeout` / `setInterval` as a browser has them: a handler, a delay, and a numeric id back. */
type BrowserTimer = (
  handler: unknown,
  delay?: number,
  ...args: unknown[]
) => number

/**
 * Numbers, in the order this document saw them, the events that move it forward: fetch and XHR answers (reported by
 * the network collector), timer and animation-frame callbacks, and input events. Installed only with `recordOrder`,
 * before any page script under a preload, so the page's own timers are wrapped.
 */
export class OrderRecorder {
  readonly #doc = documentId()
  #seq = 0
  #events: OrderEvent[] = []
  /** Calls made so far to each `METHOD URL`, so a repeated call is told apart from the first. */
  #calls = new Map<string, number>()
  /** Timers and frames made so far, so a replay finds each by its place rather than the browser's id. */
  #timersMade = 0
  #framesMade = 0
  /** In an ordered replay: holds timers and frames until released, and is told what the page saw. */
  readonly #replay: OrderReplay | undefined
  /** What the page looks like and did between events, for a strict replay to compare. */
  readonly #footprint = new PageFootprint()

  constructor(replay?: OrderReplay) {
    this.#replay = replay
    this.#wrapTimers()
    this.#listenToInput()
  }

  /** Where the page is in its sequence now: a command about to run falls after this. */
  mark(): PageSeq {
    const dom = this.#footprint.dom()
    return { doc: this.#doc, seq: this.#seq, ...(dom ? { dom } : {}) }
  }

  /** A request's absolute URL and call number, taken once when it is made and reused for its answer. */
  callOf(method: string, url: string): OrderedCall {
    const absolute = absoluteUrl(url)
    const key = `${method} ${absolute}`
    const call = this.#calls.get(key) ?? 0
    this.#calls.set(key, call + 1)
    this.#footprint.did(`request ${key}`)
    return { url: absolute, call }
  }

  answered(method: string, request: OrderedCall, ok: boolean): void {
    this.#record(ok ? 'answer' : 'answer-failed', {
      method,
      url: request.url,
      call: request.call
    })
  }

  /** Runs a replay step in the page; null when this recorder is not replaying. A `state` step reads the page now. */
  replay(step: OrderReplayStep): Promise<OrderReplayResult> | null {
    if (!this.#replay) {
      return null
    }
    if (step.step === 'state') {
      const own = step.doc === undefined || step.doc === this.#doc
      return Promise.resolve({
        seen: own,
        settled: own,
        doc: this.#doc,
        ...(own ? { dom: this.#footprint.dom() } : {})
      })
    }
    return this.#replay.run(step)
  }

  getArtifacts(): OrderEvent[] {
    return this.#events
  }

  clear(): void {
    this.#events = []
  }

  #record(kind: OrderEventKind, detail: Partial<OrderEvent>): void {
    this.#seq++
    // Taken before the event's own handlers run: the page as the events before it left it.
    const dom = kind === 'frame' ? undefined : this.#footprint.dom()
    const effects = this.#footprint.takeEffects()
    const event: OrderEvent = {
      doc: this.#doc,
      seq: this.#seq,
      t: pageNow(),
      kind,
      ...detail,
      ...(dom ? { dom } : {}),
      ...(effects ? { effects } : {})
    }
    this.#events.push(event)
    this.#replay?.saw(event)
  }

  #wrapTimers(): void {
    const self = this
    const replay = this.#replay
    // The browser's signature; the Node typings merged into this build would type the id as a Timeout object.
    const realSetTimeout = window.setTimeout as unknown as BrowserTimer
    const realSetInterval = window.setInterval as unknown as BrowserTimer
    const wrapTimer = (real: BrowserTimer, repeat: boolean): BrowserTimer =>
      function (this: unknown, handler, delay, ...args) {
        if (typeof handler !== 'function') {
          return real.call(window, handler, delay, ...args)
        }
        self.#footprint.did(
          `${repeat ? 'interval' : 'timer'} ${Number(delay) || 0} ms`
        )
        const made = self.#timersMade++
        let id = 0
        const recordedDelay = timerDelay(delay)
        const fired = function (this: unknown, ...callArgs: unknown[]) {
          self.#record('timer', {
            timer: id,
            delay: recordedDelay,
            repeat,
            made
          })
          return (handler as Callback).apply(this, callArgs)
        }
        id = replay
          ? replay.holdTimer(
              made,
              () => fired.apply(window, args),
              repeat,
              recordedDelay
            )
          : real.call(window, fired, delay, ...args)
        return id
      }
    window.setTimeout = keepReal(
      wrapTimer(realSetTimeout, false),
      realSetTimeout
    ) as unknown as typeof window.setTimeout
    window.setInterval = keepReal(
      wrapTimer(realSetInterval, true),
      realSetInterval
    ) as unknown as typeof window.setInterval
    this.#wrapClears(replay)
    this.#wrapFrames()
  }

  /** Notes each clear the page makes; in a replay, clearing a held timer or frame drops it there, and any other id goes
   *  to the browser. */
  #wrapClears(replay: OrderReplay | undefined): void {
    const footprint = this.#footprint
    const realClearTimeout = window.clearTimeout
    const realClearInterval = window.clearInterval
    const realCancelFrame = window.cancelAnimationFrame
    // The browser's signature, as for the timers above.
    window.clearTimeout = keepReal(function (id?: number) {
      footprint.did('cleared a timer')
      if (!replay?.clearTimer(id)) {
        realClearTimeout.call(window, id)
      }
    }, realClearTimeout) as unknown as typeof window.clearTimeout
    window.clearInterval = keepReal(function (id?: number) {
      footprint.did('cleared an interval')
      if (!replay?.clearTimer(id)) {
        realClearInterval.call(window, id)
      }
    }, realClearInterval) as unknown as typeof window.clearInterval
    if (typeof realCancelFrame === 'function') {
      window.cancelAnimationFrame = keepReal(function (id: number) {
        footprint.did('cancelled a frame')
        if (!replay?.cancelFrame(id)) {
          realCancelFrame.call(window, id)
        }
      }, realCancelFrame)
    }
  }

  #wrapFrames(): void {
    const self = this
    const replay = this.#replay
    const realFrame = window.requestAnimationFrame
    if (typeof realFrame !== 'function') {
      return
    }
    window.requestAnimationFrame = keepReal(function (
      callback: FrameRequestCallback
    ) {
      if (typeof callback !== 'function') {
        return realFrame.call(window, callback)
      }
      self.#footprint.did('frame')
      const made = self.#framesMade++
      let id = 0
      const fired = (time: number) => {
        self.#record('frame', { timer: id, made })
        callback.call(window, time)
      }
      id = replay
        ? replay.holdFrame(made, () => fired(replay.now()))
        : realFrame.call(window, fired)
      return id
    }, realFrame)
  }

  #listenToInput(): void {
    for (const type of ORDERED_INPUTS) {
      window.addEventListener(
        type,
        (event) => {
          if (event.isTrusted) {
            this.#record('input', {
              input: type,
              target: describeTarget(event.target)
            })
          }
        },
        { capture: true }
      )
    }
  }
}
