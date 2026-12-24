import { describe, it, expect, vi } from 'vitest'
import {
  attachBidiListeners,
  openDialogs,
  restartBidiCapture,
  subscribeCaptureEvents
} from '../src/bidi-listeners.js'
import type { NetworkRequest } from '@wdio/devtools-shared'
import type { SessionCapturer } from '../src/session.js'

function fakeBrowser(subscribe: () => Promise<void>) {
  const listeners = new Map<string, (event: unknown) => void>()
  const browser = {
    on: vi.fn((name: string, listener: (event: unknown) => void) => {
      listeners.set(name, listener)
    }),
    sessionSubscribe: vi.fn(subscribe)
  }
  return { browser: browser as unknown as WebdriverIO.Browser, listeners }
}

/** The capturer members core's sinks and the log listener reach. */
function fakeCapturer() {
  return {
    consoleLogs: [],
    bidiNetworkObserved: false,
    networkRequests: [] as NetworkRequest[],
    sendUpstream: vi.fn(),
    recordNetworkRequests: vi.fn(),
    handleLogEntryAdded: vi.fn()
  }
}

describe('attachBidiListeners', () => {
  it('subscribes network.responseStarted, which WDIO leaves unsubscribed', async () => {
    const { browser } = fakeBrowser(async () => {})
    await attachBidiListeners(
      browser,
      fakeCapturer() as unknown as SessionCapturer
    )
    expect(browser.sessionSubscribe).toHaveBeenCalledWith({
      events: ['network.responseStarted']
    })
  })

  it("feeds each network event to core's rows: a 404 the browser then cancels keeps its status", async () => {
    const { browser, listeners } = fakeBrowser(async () => {})
    const capturer = fakeCapturer()
    await attachBidiListeners(browser, capturer as unknown as SessionCapturer)
    listeners.get('network.beforeRequestSent')?.({
      request: {
        request: 'S1',
        url: 'https://site.test/app.js',
        method: 'GET'
      },
      timestamp: 1
    })
    listeners.get('network.responseStarted')?.({
      request: { request: 'S1' },
      response: { status: 404, statusText: 'Not Found', headers: [] }
    })
    listeners.get('network.fetchError')?.({
      request: { request: 'S1' },
      errorText: 'net::ERR_ABORTED'
    })
    expect(capturer.bidiNetworkObserved).toBe(true)
    expect(capturer.recordNetworkRequests.mock.calls.flat(2)).toEqual([
      expect.objectContaining({ id: 'S1', url: 'https://site.test/app.js' }),
      expect.objectContaining({
        id: 'S1',
        status: 404,
        error: 'net::ERR_ABORTED'
      })
    ])
  })

  it("starts a reloaded session's rows afresh, so a reused request id takes none of the last session's row", async () => {
    const { browser, listeners } = fakeBrowser(async () => {})
    const capturer = fakeCapturer()
    await attachBidiListeners(browser, capturer as unknown as SessionCapturer)
    const send = (timestamp: number) =>
      listeners.get('network.beforeRequestSent')?.({
        request: { request: '7', url: 'https://site.test/', method: 'GET' },
        timestamp
      })
    send(1_000)

    await restartBidiCapture(browser)
    send(9_000)

    expect(
      capturer.recordNetworkRequests.mock.calls
        .flat(2)
        .map(({ wallTime, startTime }: NetworkRequest) => [wallTime, startTime])
    ).toEqual([
      [1_000, 1_000],
      [9_000, 9_000]
    ])
  })

  it('knows while a dialog is open, in any tab', async () => {
    const { browser, listeners } = fakeBrowser(async () => {})
    await attachBidiListeners(
      browser,
      fakeCapturer() as unknown as SessionCapturer
    )
    const tell = (event: string, context: string) =>
      listeners.get(`browsingContext.userPrompt${event}`)?.({ context })
    tell('Opened', 'tab-1')
    tell('Opened', 'tab-2')
    tell('Closed', 'tab-1')
    expect(openDialogs(browser)?.any).toBe(true)
    tell('Closed', 'tab-2')
    expect(openDialogs(browser)?.any).toBe(false)
  })

  it('keeps every listener when the browser refuses the subscription', async () => {
    const { browser, listeners } = fakeBrowser(async () => {
      throw new Error('unknown event')
    })
    await expect(
      attachBidiListeners(browser, fakeCapturer() as unknown as SessionCapturer)
    ).resolves.toBeUndefined()
    expect([...listeners.keys()]).toEqual([
      'network.beforeRequestSent',
      'network.responseStarted',
      'network.responseCompleted',
      'network.fetchError',
      'browsingContext.userPromptOpened',
      'browsingContext.userPromptClosed',
      'log.entryAdded'
    ])
  })
})

describe('subscribeCaptureEvents', () => {
  it('subscribes the event on the browser’s current session', async () => {
    const { browser } = fakeBrowser(async () => {})
    await subscribeCaptureEvents(browser)
    expect(browser.sessionSubscribe).toHaveBeenCalledWith({
      events: ['network.responseStarted']
    })
  })

  it('resolves when the browser refuses it', async () => {
    const { browser } = fakeBrowser(async () => {
      throw new Error('unknown event')
    })
    await expect(subscribeCaptureEvents(browser)).resolves.toBeUndefined()
  })
})
