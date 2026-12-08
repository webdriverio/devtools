import logger from '@wdio/logger'
import { PageBodies } from '@wdio/devtools-core'
import { startPageBodies } from './page-bodies.js'
import type { SessionCapturer } from './session.js'

const log = logger('@wdio/devtools-service:bidi-listeners')

// reloadSession keeps the browser object, so its listeners and their page-body reader outlive the session they began in.
const pageBodiesOf = new WeakMap<WebdriverIO.Browser, PageBodies>()

/** A reloaded session registers a collector of its own for the listeners already attached. */
export async function restartPageBodies(
  browser: WebdriverIO.Browser | undefined
): Promise<void> {
  const pageBodies = browser && pageBodiesOf.get(browser)
  if (browser && pageBodies) {
    await startPageBodies(browser, pageBodies)
  }
}

/**
 * Subscribe a SessionCapturer to the BiDi event stream coming off a
 * WebdriverIO browser — network request lifecycle (3 events) + browser
 * console (`log.entryAdded`). Idempotent only in the sense that the caller
 * should gate it (e.g. with a one-shot flag); this function will register a
 * fresh listener on each call.
 *
 * Registration only — WDIO subscribes both the network and log events itself,
 * so no session.subscribe is issued here.
 */
export async function attachBidiListeners(
  browser: WebdriverIO.Browser,
  capturer: SessionCapturer
): Promise<void> {
  const pageBodies = new PageBodies()
  pageBodiesOf.set(browser, pageBodies)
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
  browser.on('network.responseCompleted', (event) => {
    const response = event as unknown as BidiResponseCompleted
    const row = capturer.handleNetworkResponseCompleted(response)
    if (row) {
      pageBodies.attach(
        event,
        response.request.request,
        () => capturer.networkRequests.find(({ id }) => id === row.id) ?? row,
        (withBody) => capturer.recordNetworkRequests([withBody])
      )
    }
  })
  browser.on('network.fetchError', (event) => {
    capturer.handleNetworkFetchError(event as unknown as BidiFetchError)
  })
  browser.on('log.entryAdded', (event) => {
    capturer.handleLogEntryAdded(event as unknown as BidiLogEntry)
  })

  log.info('✓ BiDi network + log event listeners registered')
  await startPageBodies(browser, pageBodies)
}
