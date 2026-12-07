import logger from '@wdio/logger'
import { errorMessage } from '@wdio/devtools-core'

const log = logger('@wdio/devtools-service:reused-session')

/**
 * Leaves a browser session a previous run left open as a new one would start, except for its HTTP cache: one
 * window on `about:blank`, no cookies, and no storage on the origin the last run ended on. Called before the service
 * holds the browser, so its command hooks record none of it.
 */
export async function resetReusedSession(
  browser: WebdriverIO.Browser
): Promise<void> {
  try {
    const [first, ...others] = await browser.getWindowHandles()
    for (const handle of others) {
      await browser.switchToWindow(handle)
      await browser.closeWindow()
    }
    if (first) {
      await browser.switchToWindow(first)
    }
    // The page the last run ended on is still loaded, so its origin's storage is reachable from it.
    await browser.execute(() => {
      try {
        localStorage.clear()
        sessionStorage.clear()
      } catch {
        // An opaque origin (about:blank, a data: URL) has no storage to clear.
      }
    })
    await browser.deleteCookies()
    await browser.url('about:blank')
  } catch (error) {
    log.warn(`could not reset the reused session: ${errorMessage(error)}`)
  }
}
