import logger from '@wdio/logger'
import { errorMessage } from '@wdio/devtools-core'
import { RUNNER_ENV } from '@wdio/devtools-shared'

const log = logger('@wdio/devtools-service:reused-session')

/**
 * Whether this run is a warm rerun that attached to its spec's kept session, which is reset first. WebdriverIO hands
 * an attached run the session id in its config; a plain watch-mode run attaches too, and is left as it was.
 */
export function resetsReusedSession(config: unknown): boolean {
  // WebdriverIO's options type declares no `sessionId`.
  return (
    Boolean((config as { sessionId?: unknown } | undefined)?.sessionId) &&
    process.env[RUNNER_ENV.WARM_RERUN] === '1'
  )
}

/** Clears the storage of the origin the current window shows. */
function clearOriginStorage(browser: WebdriverIO.Browser): Promise<unknown> {
  return browser.execute(() => {
    try {
      localStorage.clear()
      sessionStorage.clear()
    } catch {
      // An opaque origin (about:blank, a data: URL) has no storage to clear.
    }
  })
}

/**
 * Leaves a browser session a previous run left open as a new one would start, except for its HTTP cache: one
 * window on `about:blank`, no cookies, and no storage on the origins its windows were left on. Called before the service
 * holds the browser, so its command hooks record none of it.
 */
export async function resetReusedSession(
  browser: WebdriverIO.Browser
): Promise<void> {
  try {
    const [first, ...others] = await browser.getWindowHandles()
    // Each window still shows the page the last run left in it, so its origin's storage is cleared from there first.
    for (const handle of others) {
      await browser.switchToWindow(handle)
      await clearOriginStorage(browser)
      await browser.closeWindow()
    }
    if (first) {
      await browser.switchToWindow(first)
      await clearOriginStorage(browser)
    }
    await browser.deleteCookies()
    await browser.url('about:blank')
  } catch (error) {
    log.warn(`could not reset the reused session: ${errorMessage(error)}`)
  }
}
