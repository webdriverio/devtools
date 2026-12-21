import { describe, it, expect, vi } from 'vitest'

import { addInterceptParams } from '@wdio/devtools-core'

import { ORDER_REPLAY_EXPRESSION } from '@wdio/devtools-shared'

import {
  wdioInterceptTransport,
  wdioOrderPage,
  wdioPropagationTransport
} from '../src/network-replay.js'

describe('wdioInterceptTransport', () => {
  function fakeBrowser() {
    const handlers: ((event: unknown) => void)[] = []
    const browser = {
      networkAddIntercept: vi.fn(async () => ({ intercept: 'i1' })),
      networkProvideResponse: vi.fn(async () => ({})),
      networkContinueRequest: vi.fn(async () => ({})),
      on: vi.fn((_event: string, cb: (event: unknown) => void) => {
        handlers.push(cb)
      }),
      off: vi.fn()
    }
    return { browser, handlers }
  }

  it('removes its beforeRequestSent listener when the disposer runs', () => {
    const { browser } = fakeBrowser()
    const unlisten = wdioInterceptTransport(browser as never).onBlockedRequest(
      () => {}
    )
    unlisten()
    expect(browser.off).toHaveBeenCalledWith(
      'network.beforeRequestSent',
      browser.on.mock.calls[0]![1]
    )
  })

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

describe('wdioOrderPage', () => {
  it('runs each replay step in the page and keeps only a well-formed answer', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ seen: true, settled: true, doc: 1 })
      .mockResolvedValueOnce({ seen: true, settled: true })
    const page = wdioOrderPage({ execute } as never)
    const step = {
      step: 'fire' as const,
      event: { doc: 1, seq: 1, t: 0, kind: 'timer' as const, made: 0 }
    }
    expect(await page.step(step)).toEqual({ seen: true, settled: true, doc: 1 })
    expect(execute).toHaveBeenCalledWith(ORDER_REPLAY_EXPRESSION, step)
    expect(await page.step(step)).toBeUndefined()
  })

  it('adds and removes its preload through WebdriverIO’s BiDi commands', async () => {
    const browser = {
      scriptAddPreloadScript: vi.fn(async () => ({ script: 's1' })),
      scriptRemovePreloadScript: vi.fn(async () => ({}))
    }
    const page = wdioOrderPage(browser as never)
    expect(await page.addPreloadScript('() => {}')).toBe('s1')
    await page.removePreloadScript('s1')
    expect(browser.scriptRemovePreloadScript).toHaveBeenCalledWith({
      script: 's1'
    })
  })

  it('fails a held request over BiDi', async () => {
    const browser = { networkFailRequest: vi.fn(async () => ({})) }
    await wdioInterceptTransport(browser as never).failRequest?.('r9')
    expect(browser.networkFailRequest).toHaveBeenCalledWith({ request: 'r9' })
  })
})

describe('wdioPropagationTransport', () => {
  it('continues a request with the headers it leaves with', async () => {
    const browser = {
      networkAddIntercept: vi.fn(async () => ({ intercept: 'i1' })),
      networkContinueRequest: vi.fn(async () => ({})),
      on: vi.fn()
    }
    const transport = wdioPropagationTransport(browser as never)
    const headers = [
      {
        name: 'traceparent',
        value: { type: 'string' as const, value: '00-aa-bb-01' }
      }
    ]
    await transport.continueRequest({ request: 'r1', headers })
    expect(browser.networkContinueRequest).toHaveBeenCalledWith({
      request: 'r1',
      headers
    })
  })
})
