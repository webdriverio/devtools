import { UNWRAPPED } from '../utils.js'
import {
  type OrderEvent,
  type OrderEventKind,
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

/** The wrapper, carrying the real function for the collector's own timers (`utils` `UNWRAPPED`). */
function keepReal<T extends object>(wrapper: T, real: unknown): T {
  Object.defineProperty(wrapper, UNWRAPPED, { value: real })
  return wrapper
}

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

  constructor() {
    this.#wrapTimers()
    this.#listenToInput()
  }

  /** Where the page is in its sequence now: a command about to run falls after this. */
  mark(): PageSeq {
    return { doc: this.#doc, seq: this.#seq }
  }

  /** A request's absolute URL and call number, taken once when it is made and reused for its answer. */
  callOf(method: string, url: string): OrderedCall {
    const absolute = absoluteUrl(url)
    const key = `${method} ${absolute}`
    const call = this.#calls.get(key) ?? 0
    this.#calls.set(key, call + 1)
    return { url: absolute, call }
  }

  answered(method: string, request: OrderedCall, ok: boolean): void {
    this.#record(ok ? 'answer' : 'answer-failed', {
      method,
      url: request.url,
      call: request.call
    })
  }

  getArtifacts(): OrderEvent[] {
    return this.#events
  }

  clear(): void {
    this.#events = []
  }

  #record(kind: OrderEventKind, detail: Partial<OrderEvent>): void {
    this.#seq++
    this.#events.push({
      doc: this.#doc,
      seq: this.#seq,
      t: performance.now(),
      kind,
      ...detail
    })
  }

  #wrapTimers(): void {
    const self = this
    // The browser's signature; the Node typings merged into this build would type the id as a Timeout object.
    const realSetTimeout = window.setTimeout as unknown as BrowserTimer
    const realSetInterval = window.setInterval as unknown as BrowserTimer
    const realFrame = window.requestAnimationFrame
    const wrapTimer = (real: BrowserTimer, repeat: boolean): BrowserTimer =>
      function (this: unknown, handler, delay, ...args) {
        if (typeof handler !== 'function') {
          return real.call(window, handler, delay, ...args)
        }
        let id = 0
        const recordedDelay = timerDelay(delay)
        const fired = function (this: unknown, ...callArgs: unknown[]) {
          self.#record('timer', { timer: id, delay: recordedDelay, repeat })
          return (handler as Callback).apply(this, callArgs)
        }
        id = real.call(window, fired, delay, ...args)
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
    if (typeof realFrame === 'function') {
      window.requestAnimationFrame = keepReal(function (
        callback: FrameRequestCallback
      ) {
        if (typeof callback !== 'function') {
          return realFrame.call(window, callback)
        }
        let id = 0
        id = realFrame.call(window, (time: number) => {
          self.#record('frame', { timer: id })
          callback.call(window, time)
        })
        return id
      }, realFrame)
    }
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
