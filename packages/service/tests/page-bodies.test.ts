import { describe, expect, it, vi } from 'vitest'
import { BIDI_SETUP_TIMEOUT_MS, PageBodies } from '@wdio/devtools-core'
import type { NetworkRequest } from '@wdio/devtools-shared'

import {
  attachBidiListeners,
  restartBidiCapture
} from '../src/bidi-listeners.js'
import { startPageBodies, wdioPageBodyCommands } from '../src/page-bodies.js'
import type { SessionCapturer } from '../src/session.js'

// A stand-in for the WebdriverIO client: only the commands and event hook the code under test reads.
const browserWith = (client: Record<string, unknown>) =>
  client as unknown as WebdriverIO.Browser

describe('wdioPageBodyCommands', () => {
  it("speaks WebdriverIO's own data-collector commands", async () => {
    const networkAddDataCollector = vi.fn(async () => ({ collector: 'c1' }))
    const networkGetData = vi.fn(async () => ({
      bytes: { type: 'string', value: '<h1>Login</h1>' }
    }))
    const commands = wdioPageBodyCommands(
      browserWith({ networkAddDataCollector, networkGetData })
    )
    expect(
      await commands?.addDataCollector({
        dataTypes: ['response'],
        maxEncodedDataSize: 10
      })
    ).toBe('c1')
    expect(
      await commands?.getData({
        dataType: 'response',
        collector: 'c1',
        request: 'R1',
        disown: true
      })
    ).toEqual({ type: 'string', value: '<h1>Login</h1>' })
    expect(networkGetData).toHaveBeenCalledWith(
      expect.objectContaining({ request: 'R1', disown: true })
    )
  })

  it('offers nothing on a client that predates data collectors', () => {
    expect(wdioPageBodyCommands(browserWith({}))).toBeUndefined()
  })

  it('registers no collector on a session without BiDi', async () => {
    const networkAddDataCollector = vi.fn(async () => ({ collector: 'c1' }))
    const started = await startPageBodies(
      browserWith({
        isBidi: false,
        networkAddDataCollector,
        networkGetData: vi.fn()
      }),
      new PageBodies()
    )
    expect(started).toBe(false)
    expect(networkAddDataCollector).not.toHaveBeenCalled()
  })
})

describe('attachBidiListeners with page bodies', () => {
  it("records a page load's row again with its HTML", async () => {
    const listeners: Record<string, (event: unknown) => void> = {}
    const browser = browserWith({
      isBidi: true,
      on: (name: string, listener: (event: unknown) => void) => {
        listeners[name] = listener
      },
      networkAddDataCollector: async () => ({ collector: 'c1' }),
      networkGetData: async () => ({
        bytes: { type: 'string', value: '<h1>Login</h1>' }
      })
    })
    const recorded: NetworkRequest[] = []
    // The capturer members core's sinks and the log listener reach; the rest of the class is never touched.
    const capturer = {
      consoleLogs: [],
      bidiNetworkObserved: false,
      sendUpstream: vi.fn(),
      recordNetworkRequests: (rows: NetworkRequest[]) => recorded.push(...rows),
      handleLogEntryAdded: vi.fn()
    } as unknown as SessionCapturer
    await attachBidiListeners(browser, capturer)
    listeners['network.beforeRequestSent']({
      request: {
        request: 'R1',
        url: 'https://site.test/login',
        method: 'GET',
        headers: []
      },
      timestamp: 1
    })
    listeners['network.responseCompleted']({
      request: { request: 'R1' },
      navigation: 'nav-1',
      response: {
        status: 200,
        mimeType: 'text/html',
        headers: [
          {
            name: 'Content-Type',
            value: { type: 'string', value: 'text/html' }
          }
        ]
      },
      timestamp: 2
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(recorded.at(-1)).toMatchObject({
      id: 'R1',
      url: 'https://site.test/login',
      status: 200,
      type: 'document',
      responseBody: '<h1>Login</h1>',
      navigation: 'nav-1'
    })
  })
})

describe('restartBidiCapture', () => {
  it('registers a collector for a reloaded session only where listeners are attached', async () => {
    const networkAddDataCollector = vi.fn(async () => ({ collector: 'c2' }))
    const attached = browserWith({
      isBidi: true,
      on: () => {},
      networkAddDataCollector,
      networkGetData: vi.fn()
    })
    await restartBidiCapture(attached)
    await restartBidiCapture(undefined)
    expect(networkAddDataCollector).not.toHaveBeenCalled()
    // The capturer is never reached: no event is emitted.
    await attachBidiListeners(attached, {} as unknown as SessionCapturer)
    await restartBidiCapture(attached)
    expect(networkAddDataCollector).toHaveBeenCalledTimes(2)
  })
})

describe('startPageBodies on a browser that never answers', () => {
  it('gives up at the setup ceiling so the session goes on', async () => {
    vi.useFakeTimers()
    try {
      const started = startPageBodies(
        browserWith({
          isBidi: true,
          networkAddDataCollector: () => new Promise(() => {}),
          networkGetData: vi.fn()
        }),
        new PageBodies()
      )
      await vi.advanceTimersByTimeAsync(BIDI_SETUP_TIMEOUT_MS)
      await expect(started).resolves.toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
