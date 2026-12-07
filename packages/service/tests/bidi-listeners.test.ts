import { describe, it, expect, vi } from 'vitest'
import {
  attachBidiListeners,
  subscribeResponseStarted
} from '../src/bidi-listeners.js'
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

function fakeCapturer() {
  return {
    handleNetworkRequestStarted: vi.fn(),
    handleNetworkResponseStarted: vi.fn(),
    handleNetworkResponseCompleted: vi.fn(),
    handleNetworkFetchError: vi.fn(),
    handleLogEntryAdded: vi.fn()
  } as unknown as SessionCapturer
}

describe('attachBidiListeners', () => {
  it('subscribes network.responseStarted, which WDIO leaves unsubscribed', async () => {
    const { browser, listeners } = fakeBrowser(async () => {})
    const capturer = fakeCapturer()
    await attachBidiListeners(browser, capturer)
    expect(browser.sessionSubscribe).toHaveBeenCalledWith({
      events: ['network.responseStarted']
    })
    listeners.get('network.responseStarted')?.({ request: { request: 'S1' } })
    expect(capturer.handleNetworkResponseStarted).toHaveBeenCalledWith({
      request: { request: 'S1' }
    })
  })

  it('keeps every listener when the browser refuses the subscription', async () => {
    const { browser, listeners } = fakeBrowser(async () => {
      throw new Error('unknown event')
    })
    await expect(
      attachBidiListeners(browser, fakeCapturer())
    ).resolves.toBeUndefined()
    expect([...listeners.keys()]).toEqual([
      'network.beforeRequestSent',
      'network.responseStarted',
      'network.responseCompleted',
      'network.fetchError',
      'log.entryAdded'
    ])
  })
})

describe('subscribeResponseStarted', () => {
  it('subscribes the event on the browser’s current session', async () => {
    const { browser } = fakeBrowser(async () => {})
    await subscribeResponseStarted(browser)
    expect(browser.sessionSubscribe).toHaveBeenCalledWith({
      events: ['network.responseStarted']
    })
  })

  it('resolves when the browser refuses it', async () => {
    const { browser } = fakeBrowser(async () => {
      throw new Error('unknown event')
    })
    await expect(subscribeResponseStarted(browser)).resolves.toBeUndefined()
  })
})
