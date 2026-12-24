// Reads that run beside the test instead of holding its next command up. They go to the browser past WebdriverIO's
// command wrapper: it skips every command's hooks while any hook runs, so a wrapped read would lose the user's rows.

import {
  bidiShots,
  captureCeilingsApply,
  OpenDialogs,
  type PageShots,
  webdriverGet
} from '@wdio/devtools-core'
import { openDialogs, pageActivitySince } from './bidi-listeners.js'
import { PAGE_SETTLE_MS } from './constants.js'
import { isAppiumSession } from './mobile.js'
import { resolveWebDriverAddress } from './webdriver-address.js'

const POLL_MS = 10
/** No request open for this long means the page load is over: a document's own requests start sooner after it. */
const QUIET_MS = 50

/** With the session they belong to: `reloadSession` keeps the browser object and opens another connection. */
const shotsOf = new WeakMap<
  WebdriverIO.Browser,
  { sessionId: string; shots: PageShots }
>()

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** WebdriverIO's BiDi connection, which its types leave out. */
interface BidiConnection {
  send(command: {
    method: string
    params: unknown
  }): Promise<{ result?: Record<string, unknown> }>
}

/** Screenshots over BiDi, which the driver takes while it runs other commands; undefined where only the classic call works, and that one holds the next command up. */
export function backgroundShots(
  browser: WebdriverIO.Browser
): PageShots | undefined {
  const known = shotsOf.get(browser)
  if (known && known.sessionId === browser.sessionId) {
    return known.shots
  }
  const bidi = (browser as unknown as { _bidiHandler?: BidiConnection })
    ._bidiHandler
  const address = resolveWebDriverAddress(browser)
  if (
    !browser.isBidi ||
    typeof bidi?.send !== 'function' ||
    !address ||
    isAppiumSession(browser) ||
    captureCeilingsApply(browser.capabilities)
  ) {
    return undefined
  }
  const shots = bidiShots({
    send: async (method, params) =>
      (await bidi.send({ method, params })).result ?? {},
    dialogs: openDialogs(browser) ?? new OpenDialogs(),
    context: () => webdriverGet<string>(address, browser.sessionId, 'window'),
    classic: () =>
      webdriverGet<string>(address, browser.sessionId, 'screenshot')
  })
  shotsOf.set(browser, { sessionId: browser.sessionId, shots })
  return shots
}

/** One read due after a delay, or earlier when `flush` asks for it. */
export class DeferredRead {
  #read: (() => Promise<void>) | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #running: Promise<void> | undefined

  schedule(read: () => Promise<void>, delayMs: number): void {
    void this.flush()
    this.#read = read
    this.#timer = setTimeout(() => void this.flush(), delayMs)
  }

  /** Starts the read now if it is still due and resolves when it is done; undefined when there is none. */
  flush(): Promise<void> | undefined {
    clearTimeout(this.#timer)
    const read = this.#read
    this.#read = undefined
    if (read) {
      // One started earlier may still run, and whoever waits needs that one too.
      const running = Promise.all([this.#running, read()])
        .then(() => {})
        .finally(() => {
          if (this.#running === running) {
            this.#running = undefined
          }
        })
      this.#running = running
    }
    return this.#running
  }
}

/** Waits for what a click or navigation started to finish loading, at most `PAGE_SETTLE_MS` after it ended. Returns at once when it started nothing. */
export async function pageLoaded(
  browser: WebdriverIO.Browser,
  change: { startedAt: number; endedAt: number }
): Promise<void> {
  const deadline = change.endedAt + PAGE_SETTLE_MS
  let quietSince: number | undefined
  for (let now = Date.now(); now < deadline; now = Date.now()) {
    const activity = pageActivitySince(browser, change.startedAt)
    if (activity === 'none') {
      return
    }
    if (activity === 'done') {
      quietSince ??= now
      if (now - quietSince >= QUIET_MS) {
        return
      }
    } else {
      quietSince = undefined
    }
    await sleep(POLL_MS)
  }
}
