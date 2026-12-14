/** The real timer under one `recordOrder` wrapped: the collector's own timers are not page events to order by. */
export const UNWRAPPED = '__wdioUnwrapped'

export function unwrapped<T>(fn: T): T {
  return (fn as { [UNWRAPPED]?: T })[UNWRAPPED] ?? fn
}

/** The wrapper, carrying the real function for the collector's own use (`unwrapped`). */
export function keepReal<T extends object>(wrapper: T, real: unknown): T {
  Object.defineProperty(wrapper, UNWRAPPED, { value: real })
  return wrapper
}

/** The real `setTimeout`, for the collector's own timers. Typed as the browser has it: the Node typings merged into
 *  this build would type its id as a Timeout object. */
export const ownSetTimeout = (callback: () => void, delay: number): number =>
  (
    unwrapped(window.setTimeout) as unknown as (
      callback: () => void,
      delay: number
    ) => number
  ).call(window, callback, delay)

/** The real `requestAnimationFrame`, for the collector's own frames. */
export const ownFrame = (callback: FrameRequestCallback): number =>
  unwrapped(window.requestAnimationFrame).call(window, callback)

/** The real `clearTimeout`, for the collector's own: a wrapped clear is noted as something the page did. */
export const ownClearTimeout = (id: number | undefined): void =>
  unwrapped(window.clearTimeout).call(window, id)

/** The real `cancelAnimationFrame`, for the collector's own: a wrapped cancel is noted as something the page did. */
export const ownCancelFrame = (id: number): void =>
  unwrapped(window.cancelAnimationFrame).call(window, id)

// An ordered replay pins the page's clock and seeds its randomness (`OrderRecorder`); the collector's own timestamps
// and ids stay real. Read through `unwrapped`, so a collector bundle evaluated after the pin still reads the real ones.

/** The real `Date.now()`. */
export const wallNow = (): number => unwrapped(Date.now).call(Date)

/** The real `performance.now()`. */
export const pageNow = (): number =>
  unwrapped(performance.now).call(performance)

/** The real `Math.random()`. */
export const ownRandom = (): number => unwrapped(Math.random).call(Math)
