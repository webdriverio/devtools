import logger from '@wdio/logger'
import {
  BidiNetworkEvents,
  buildBidiSinks,
  errorMessage,
  OpenDialogs,
  PageBodies
} from '@wdio/devtools-core'
import { startPageBodies } from './page-bodies.js'
import type { SessionCapturer } from './session.js'

const log = logger('@wdio/devtools-service:bidi-listeners')

interface BidiCapture {
  network: BidiNetworkEvents
  pageBodies: PageBodies
  dialogs: OpenDialogs
}

// reloadSession keeps the browser object, so its listeners, their rows and their page-body reader outlive the session they began in.
const captureOf = new WeakMap<WebdriverIO.Browser, BidiCapture>()

/** What the page has asked for since then; undefined when BiDi reports no network here. */
export function pageActivitySince(
  browser: WebdriverIO.Browser,
  wallTime: number
): ReturnType<BidiNetworkEvents['activitySince']> | undefined {
  return captureOf.get(browser)?.network.activitySince(wallTime)
}

/** The browser's open dialogs (alert, confirm, prompt); undefined when BiDi reports none here. */
export function openDialogs(
  browser: WebdriverIO.Browser
): OpenDialogs | undefined {
  return captureOf.get(browser)?.dialogs
}

/** A reloaded session starts from no tracked rows, and registers a collector of its own, for the listeners already attached. */
export async function restartBidiCapture(
  browser: WebdriverIO.Browser | undefined
): Promise<void> {
  const capture = browser && captureOf.get(browser)
  if (browser && capture) {
    capture.network.reset()
    capture.dialogs.clear()
    await startPageBodies(browser, capture.pageBodies)
  }
}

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
  const pageBodies = new PageBodies()
  // Core makes the rows, as it does for every adapter; its handlers narrow each event themselves.
  const network = new BidiNetworkEvents(
    buildBidiSinks(capturer),
    (level, message) => log[level](message),
    pageBodies
  )
  const dialogs = new OpenDialogs()
  captureOf.set(browser, { network, pageBodies, dialogs })
  log.info('Setting up BiDi network event listeners...')

  browser.on('network.beforeRequestSent', (event) => network.requestSent(event))
  browser.on('network.responseStarted', (event) =>
    network.responseStarted(event)
  )
  browser.on('network.responseCompleted', (event) =>
    network.responseCompleted(event)
  )
  browser.on('network.fetchError', (event) => network.fetchError(event))
  browser.on('browsingContext.userPromptOpened', ({ context }) =>
    dialogs.opened(context)
  )
  browser.on('browsingContext.userPromptClosed', ({ context }) =>
    dialogs.closed(context)
  )
  // WDIO's log event type is a broader union than the handler's narrower
  // shape; the handler narrows at runtime, so the cast stays at this seam.
  type BidiLogEntry = Parameters<typeof capturer.handleLogEntryAdded>[0]
  browser.on('log.entryAdded', (event) => {
    capturer.handleLogEntryAdded(event as unknown as BidiLogEntry)
  })

  await subscribeCaptureEvents(browser)

  log.info('✓ BiDi network + log event listeners registered')
  await startPageBodies(browser, pageBodies)
}

/**
 * Subscribe the events WDIO leaves unsubscribed. A subscription
 * belongs to its session, so this runs again after `reloadSession`; WDIO then
 * re-subscribes only its own events.
 */
export async function subscribeCaptureEvents(
  browser: WebdriverIO.Browser
): Promise<void> {
  // Its own call, so a browser that lacks the event keeps the network one.
  try {
    await browser.sessionSubscribe({
      events: ['browsingContext.userPromptClosed']
    })
  } catch (err) {
    log.warn(
      `BiDi browsingContext.userPromptClosed unavailable; commands after a dialog get no screenshot: ${errorMessage(err)}`
    )
  }
  try {
    await browser.sessionSubscribe({ events: ['network.responseStarted'] })
  } catch (err) {
    log.warn(
      `BiDi network.responseStarted unavailable; a request the browser answers and then cancels reads as status 0: ${errorMessage(err)}`
    )
  }
}
