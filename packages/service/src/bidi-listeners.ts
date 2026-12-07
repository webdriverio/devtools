import logger from '@wdio/logger'
import { errorMessage } from '@wdio/devtools-core'
import type { SessionCapturer } from './session.js'

const log = logger('@wdio/devtools-service:bidi-listeners')

/**
 * Subscribe a SessionCapturer to the BiDi event stream coming off a
 * WebdriverIO browser — network request lifecycle (4 events) + browser
 * console (`log.entryAdded`). Idempotent only in the sense that the caller
 * should gate it (e.g. with a one-shot flag); this function will register a
 * fresh listener on each call.
 *
 * WDIO subscribes the log events and every network event but
 * `network.responseStarted` itself (only `browser.mock()` adds that one), so
 * that one is subscribed here. Without it a request the browser answers and
 * then cancels, such as a 404 script, closes as status 0.
 */
export async function attachBidiListeners(
  browser: WebdriverIO.Browser,
  capturer: SessionCapturer
): Promise<void> {
  log.info('Setting up BiDi network event listeners...')

  // WDIO's BiDi event types are a broader union than our handlers'
  // narrower expected shape. The handlers do their own runtime narrowing;
  // the cast at this seam is intentional and isolated.
  type BidiRequestSent = Parameters<
    typeof capturer.handleNetworkRequestStarted
  >[0]
  type BidiResponseCompleted = Parameters<
    typeof capturer.handleNetworkResponseCompleted
  >[0]
  type BidiFetchError = Parameters<typeof capturer.handleNetworkFetchError>[0]
  type BidiLogEntry = Parameters<typeof capturer.handleLogEntryAdded>[0]

  browser.on('network.beforeRequestSent', (event) => {
    capturer.handleNetworkRequestStarted(event as unknown as BidiRequestSent)
  })
  browser.on('network.responseStarted', (event) => {
    capturer.handleNetworkResponseStarted(event)
  })
  browser.on('network.responseCompleted', (event) => {
    capturer.handleNetworkResponseCompleted(
      event as unknown as BidiResponseCompleted
    )
  })
  browser.on('network.fetchError', (event) => {
    capturer.handleNetworkFetchError(event as unknown as BidiFetchError)
  })
  browser.on('log.entryAdded', (event) => {
    capturer.handleLogEntryAdded(event as unknown as BidiLogEntry)
  })

  await subscribeResponseStarted(browser)

  log.info('✓ BiDi network + log event listeners registered')
}

/**
 * Subscribe the one network event WDIO leaves unsubscribed. A subscription
 * belongs to its session, so this runs again after `reloadSession`; WDIO then
 * re-subscribes only its own events.
 */
export async function subscribeResponseStarted(
  browser: WebdriverIO.Browser
): Promise<void> {
  try {
    await browser.sessionSubscribe({ events: ['network.responseStarted'] })
  } catch (err) {
    log.warn(
      `BiDi network.responseStarted unavailable; a request the browser answers and then cancels reads as status 0: ${errorMessage(err)}`
    )
  }
}
