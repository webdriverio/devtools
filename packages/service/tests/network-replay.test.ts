import { describe, it, expect, vi } from 'vitest'

import { addInterceptParams } from '@wdio/devtools-core'

import { wdioInterceptTransport } from '../src/network-replay.js'

describe('wdioInterceptTransport', () => {
  function fakeBrowser() {
    const handlers: ((event: unknown) => void)[] = []
    const browser = {
      networkAddIntercept: vi.fn(async () => ({ intercept: 'i1' })),
      networkProvideResponse: vi.fn(async () => ({})),
      networkContinueRequest: vi.fn(async () => ({})),
      on: vi.fn((_event: string, cb: (event: unknown) => void) => {
        handlers.push(cb)
      })
    }
    return { browser, handlers }
  }

  it('drives replay through WebdriverIO’s own BiDi commands and events', async () => {
    const { browser, handlers } = fakeBrowser()
    const transport = wdioInterceptTransport(browser as never)

    const params = addInterceptParams(['https://site.test/a'])
    expect(await transport.addIntercept(params)).toBe('i1')
    expect(browser.networkAddIntercept).toHaveBeenCalledWith(params)

    const seen: string[] = []
    transport.onBlockedRequest((blocked) => seen.push(blocked.request))
    expect(browser.on).toHaveBeenCalledWith(
      'network.beforeRequestSent',
      expect.any(Function)
    )
    const request = { request: 'r1', method: 'GET', url: 'https://site.test/a' }
    handlers.forEach((cb) => {
      cb({ isBlocked: true, intercepts: ['i1'], request })
      cb({ isBlocked: false, request })
    })
    expect(seen).toEqual(['r1'])

    await transport.continueRequest('r1')
    expect(browser.networkContinueRequest).toHaveBeenCalledWith({
      request: 'r1'
    })
  })
})
