// Row screenshots, taken over BiDi beside the test. A command that can change the page drops the ones not taken yet, or waits
// for those worth it (`keepsShot`), so none shows a later page.

import { seleniumShots, type PageShots } from '@wdio/devtools-core'
import { nightwatchHttpRequest, webdriverGet } from './helpers/webdriverHttp.js'
import type { NightwatchBrowser } from './types.js'

interface HttpRequest {
  reqOptions?: { method?: string; path?: string }
  data?: unknown
  emit(event: 'error', err: unknown): boolean
}

type Send = (this: HttpRequest) => HttpRequest

const shotsOf = new Map<string, PageShots>()
const patched = new WeakSet<object>()

const SESSION_PATH = /\/session\/([^/]+)/
/** Lookups and logs, which WebDriver reads by POST. */
const READ_PATHS = /\/(elements?|log)$/
/** The scripts selenium-webdriver runs for `isDisplayed` and `getAttribute`, named in their first comment. */
const READ_SCRIPTS = /^\{"script":"\/\* (isDisplayed|getAttribute) \*\//

const ENDS_PAGE = /\/session\/[^/]+(\/window)?$/

/** Before the session's next command and after its BiDi attach; undefined where only the classic call works. */
export async function startRowShots(
  browser: NightwatchBrowser
): Promise<PageShots | undefined> {
  const { driver, sessionId } = browser as {
    driver?: unknown
    sessionId?: string | null
  }
  if (!sessionId || !holdPageChanges()) {
    return undefined
  }
  const shots = await seleniumShots(driver, browser.capabilities, {
    context: () => webdriverGet<string>(browser, 'window'),
    classic: () => webdriverGet<string>(browser, 'screenshot')
  })
  if (shots) {
    // One session runs at a time here, so an earlier one's shots are over.
    shotsOf.clear()
    shotsOf.set(sessionId, shots)
  }
  return shots
}

/** The shots a request has to wait for: those of its session, when it can change that session's page. */
function shotsBefore({
  reqOptions,
  data
}: HttpRequest): Promise<unknown> | undefined {
  const { method, path = '' } = reqOptions ?? {}
  if (
    method === 'GET' ||
    READ_PATHS.test(path) ||
    READ_SCRIPTS.test(String(data ?? ''))
  ) {
    return undefined
  }
  const shots = shotsOf.get(SESSION_PATH.exec(path)?.[1] ?? '')
  // Closing a window or the session: the last chance for the shots asked for.
  return method === 'DELETE' && ENDS_PAGE.test(path)
    ? shots?.settled()
    : shots?.beforeChange()
}

/** Wraps Nightwatch's own HTTP client: its queue shows a command when the test enqueues it, not when it runs. False when that client cannot be found. */
function holdPageChanges(): boolean {
  const proto = (nightwatchHttpRequest() as { prototype?: { send?: Send } })
    ?.prototype
  const send = proto?.send
  if (typeof send !== 'function') {
    return false
  }
  if (!patched.has(send)) {
    const shotsFirst: Send = function shotsFirst() {
      const shots = shotsBefore(this)
      if (!shots) {
        return send.call(this)
      }
      // Nightwatch rejects the command on a throw from `send`, which nothing would catch here, or on this event.
      void shots
        .then(() => send.call(this))
        .catch((err) => this.emit('error', err))
      return this
    }
    patched.add(shotsFirst)
    proto!.send = shotsFirst
  }
  return true
}
