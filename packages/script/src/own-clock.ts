import { unwrapped } from './utils.js'

// An ordered replay pins the page's clock and seeds its randomness (`OrderRecorder`); the collector's own timestamps
// and ids stay real. Read through `unwrapped`, so a collector bundle evaluated after the pin still reads the real ones.

/** The real `Date.now()`. */
export const wallNow = (): number => unwrapped(Date.now).call(Date)

/** The real `performance.now()`. */
export const pageNow = (): number =>
  unwrapped(performance.now).call(performance)

/** The real `Math.random()`. */
export const ownRandom = (): number => unwrapped(Math.random).call(Math)
