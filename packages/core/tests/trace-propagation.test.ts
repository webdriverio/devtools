import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TestTraceContext } from '@wdio/devtools-shared'

import type { BidiHeader, BlockedRequest } from '../src/network-replay-bidi.js'
import {
  originPatterns,
  propagateTraceContext,
  propagateTraceContextViaCdp,
  type CdpFetchSession,
  type CdpRequestPaused,
  type PropagationTransport
} from '../src/trace-propagation.js'

const TRACE_ID = '0af7651916cd43dd8448eb211c80319c'
const SPAN_ID = 'b7ad6b7169203331'
const CONTEXT: TestTraceContext = {
  traceId: TRACE_ID,
  spanId: SPAN_ID,
  traceFlags: 1
}
const TRACEPARENT = `00-${TRACE_ID}-${SPAN_ID}-01`
const ACCEPT = {
  name: 'accept',
  value: { type: 'string', value: '*/*' }
} as const
const URL = 'https://app.test/api'
const ORIGIN = 'https://app.test'

function fakeTransport(intercept = 'i1') {
  let listener: (request: BlockedRequest) => void = () => {}
  const transport = {
    addIntercept: vi.fn(async () => intercept),
    onBlockedRequest: vi.fn((cb: (request: BlockedRequest) => void) => {
      listener = cb
      return () => undefined
    }),
    continueRequest: vi.fn(async () => ({})),
    removeIntercept: vi.fn(async () => undefined)
  }
  const hold = (request: Partial<BlockedRequest> = {}) =>
    listener({
      request: 'r1',
      method: 'GET',
      url: URL,
      intercepts: [intercept],
      rowId: 'r1',
      headers: [ACCEPT],
      ...request
    })
  return { transport, hold }
}

function fakeCdpSession() {
  let listener: (event: CdpRequestPaused) => void = () => {}
  const session = {
    send: vi.fn(async (..._args: unknown[]) => ({})),
    on: vi.fn(
      (
        _event: 'Fetch.requestPaused',
        cb: (event: CdpRequestPaused) => void
      ) => {
        listener = cb
      }
    ),
    off: vi.fn()
  }
  const pause = (request: Partial<CdpRequestPaused['request']> = {}) =>
    listener({
      requestId: 'f1',
      request: { url: URL, headers: { accept: '*/*' }, ...request }
    })
  return { session, pause }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('propagateTraceContext', () => {
  it('continues a held request with its own headers plus the attempt’s traceparent', async () => {
    const log = vi.fn()
    const { transport, hold } = fakeTransport()
    await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => CONTEXT,
      log
    )
    hold()
    await settle()
    expect(transport.continueRequest).toHaveBeenCalledWith({
      request: 'r1',
      headers: [
        ACCEPT,
        { name: 'traceparent', value: { type: 'string', value: TRACEPARENT } }
      ]
    })
    expect(log).not.toHaveBeenCalled()
  })

  it('keeps a traceparent the page already sent, whatever the case of its name', async () => {
    const existing: BidiHeader[] = [
      ACCEPT,
      { name: 'TraceParent', value: { type: 'string', value: 'page-set' } }
    ]
    const { transport, hold } = fakeTransport()
    await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => CONTEXT,
      vi.fn()
    )
    hold({ headers: existing })
    await settle()
    expect(transport.continueRequest).toHaveBeenCalledWith({ request: 'r1' })
  })

  it('continues unchanged when no attempt is running', async () => {
    const { transport, hold } = fakeTransport()
    await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => undefined,
      vi.fn()
    )
    hold()
    await settle()
    expect(transport.continueRequest).toHaveBeenCalledWith({ request: 'r1' })
  })

  it('writes the context’s trace flags', async () => {
    const { transport, hold } = fakeTransport()
    const unsampled = { ...CONTEXT, traceFlags: 0 }
    await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => unsampled,
      vi.fn()
    )
    hold()
    await settle()
    expect(transport.continueRequest).toHaveBeenCalledWith({
      request: 'r1',
      headers: [
        ACCEPT,
        {
          name: 'traceparent',
          value: { type: 'string', value: `00-${TRACE_ID}-${SPAN_ID}-00` }
        }
      ]
    })
  })

  it('leaves requests held by another intercept alone', async () => {
    const { transport, hold } = fakeTransport()
    await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => CONTEXT,
      vi.fn()
    )
    hold({ intercepts: ['someone-else'] })
    await settle()
    expect(transport.continueRequest).not.toHaveBeenCalled()
  })

  it('passes each origin as a BiDi pattern on one intercept', async () => {
    const { transport } = fakeTransport()
    await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN, 'https://cdn.test'],
      () => CONTEXT,
      vi.fn()
    )
    expect(transport.addIntercept).toHaveBeenCalledWith({
      phases: ['beforeRequestSent'],
      urlPatterns: [
        {
          type: 'pattern',
          protocol: 'https',
          hostname: 'app.test',
          port: '443'
        },
        {
          type: 'pattern',
          protocol: 'https',
          hostname: 'cdn.test',
          port: '443'
        }
      ]
    })
  })

  it('adds no intercept for a bad origin, and names it', async () => {
    const { transport } = fakeTransport()
    await expect(
      propagateTraceContext(
        transport as PropagationTransport,
        [ORIGIN, URL],
        () => CONTEXT,
        vi.fn()
      )
    ).rejects.toThrow(`"${URL}"`)
    expect(transport.addIntercept).not.toHaveBeenCalled()
  })

  it('continues unchanged and logs when the context read throws', async () => {
    const log = vi.fn()
    const { transport, hold } = fakeTransport()
    await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => {
        throw new Error('no attempt ledger')
      },
      log
    )
    hold()
    await settle()
    expect(transport.continueRequest).toHaveBeenCalledWith({ request: 'r1' })
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('no attempt ledger')
    )
  })

  it('retries unchanged when continuing with headers fails, and logs', async () => {
    const log = vi.fn()
    const { transport, hold } = fakeTransport()
    transport.continueRequest
      .mockRejectedValueOnce(new Error('bad header'))
      .mockResolvedValueOnce({})
    await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => CONTEXT,
      log
    )
    hold()
    await settle()
    expect(transport.continueRequest).toHaveBeenLastCalledWith({
      request: 'r1'
    })
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('bad header')
    )
  })

  it('logs and does not throw into the browser when the retry fails too', async () => {
    const log = vi.fn()
    const { transport, hold } = fakeTransport()
    transport.continueRequest.mockRejectedValue(new Error('request gone'))
    await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => CONTEXT,
      log
    )
    hold()
    await settle()
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('request gone')
    )
    expect(log).toHaveBeenCalledTimes(2)
  })
})

describe('propagateTraceContext stop', () => {
  it('removes the intercept it added', async () => {
    const { transport } = fakeTransport()
    const stop = await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => CONTEXT,
      vi.fn()
    )
    await stop()
    expect(transport.removeIntercept).toHaveBeenCalledWith('i1')
  })

  it('removes the intercept once across repeated calls', async () => {
    const { transport } = fakeTransport()
    const stop = await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => CONTEXT,
      vi.fn()
    )
    await stop()
    await stop()
    expect(transport.removeIntercept).toHaveBeenCalledTimes(1)
  })

  it('stops listening for blocked requests when stopped', async () => {
    const { transport } = fakeTransport()
    const unlisten = vi.fn()
    transport.onBlockedRequest.mockReturnValueOnce(unlisten)
    const stop = await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => CONTEXT,
      vi.fn()
    )
    await stop()
    expect(unlisten).toHaveBeenCalledTimes(1)
  })

  it('with sessionGone, stops listening without removing the intercept', async () => {
    const { transport } = fakeTransport()
    const unlisten = vi.fn()
    transport.onBlockedRequest.mockReturnValueOnce(unlisten)
    const stop = await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => CONTEXT,
      vi.fn()
    )
    await stop({ sessionGone: true })
    expect(unlisten).toHaveBeenCalledTimes(1)
    expect(transport.removeIntercept).not.toHaveBeenCalled()
  })

  it('logs and resolves when the browser refuses the removal', async () => {
    const log = vi.fn()
    const { transport } = fakeTransport()
    const stop = await propagateTraceContext(
      transport as PropagationTransport,
      [ORIGIN],
      () => CONTEXT,
      log
    )
    transport.removeIntercept.mockRejectedValueOnce(new Error('session gone'))
    await expect(stop()).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('session gone')
    )
  })
})

describe('propagateTraceContextViaCdp', () => {
  it('holds XHR and Fetch requests per origin, at the request stage', async () => {
    const { session } = fakeCdpSession()
    await propagateTraceContextViaCdp(
      session as CdpFetchSession,
      [ORIGIN, 'https://cdn.test/'],
      () => CONTEXT,
      vi.fn()
    )
    expect(session.send).toHaveBeenCalledWith('Fetch.enable', {
      patterns: [
        {
          urlPattern: 'https://app.test/*',
          resourceType: 'XHR',
          requestStage: 'Request'
        },
        {
          urlPattern: 'https://app.test/*',
          resourceType: 'Fetch',
          requestStage: 'Request'
        },
        {
          urlPattern: 'https://cdn.test/*',
          resourceType: 'XHR',
          requestStage: 'Request'
        },
        {
          urlPattern: 'https://cdn.test/*',
          resourceType: 'Fetch',
          requestStage: 'Request'
        }
      ]
    })
  })

  it('escapes glob characters in the origin', async () => {
    const { session } = fakeCdpSession()
    await propagateTraceContextViaCdp(
      session as CdpFetchSession,
      ['https://a*b.test'],
      () => CONTEXT,
      vi.fn()
    )
    expect(session.send).toHaveBeenCalledWith('Fetch.enable', {
      patterns: [
        {
          urlPattern: 'https://a\\*b.test/*',
          resourceType: 'XHR',
          requestStage: 'Request'
        },
        {
          urlPattern: 'https://a\\*b.test/*',
          resourceType: 'Fetch',
          requestStage: 'Request'
        }
      ]
    })
  })

  it('continues a paused request with its own headers plus the attempt’s traceparent', async () => {
    const log = vi.fn()
    const { session, pause } = fakeCdpSession()
    await propagateTraceContextViaCdp(
      session as CdpFetchSession,
      [ORIGIN],
      () => CONTEXT,
      log
    )
    pause()
    await settle()
    expect(session.send).toHaveBeenLastCalledWith('Fetch.continueRequest', {
      requestId: 'f1',
      headers: [
        { name: 'accept', value: '*/*' },
        { name: 'traceparent', value: TRACEPARENT }
      ]
    })
    expect(log).not.toHaveBeenCalled()
  })

  it('keeps a traceparent the page already sent, whatever the case of its name', async () => {
    const { session, pause } = fakeCdpSession()
    await propagateTraceContextViaCdp(
      session as CdpFetchSession,
      [ORIGIN],
      () => CONTEXT,
      vi.fn()
    )
    pause({ headers: { TraceParent: 'page-set' } })
    await settle()
    expect(session.send).toHaveBeenLastCalledWith('Fetch.continueRequest', {
      requestId: 'f1'
    })
  })

  it('continues unchanged when no attempt is running', async () => {
    const { session, pause } = fakeCdpSession()
    await propagateTraceContextViaCdp(
      session as CdpFetchSession,
      [ORIGIN],
      () => undefined,
      vi.fn()
    )
    pause()
    await settle()
    expect(session.send).toHaveBeenLastCalledWith('Fetch.continueRequest', {
      requestId: 'f1'
    })
  })

  it('retries unchanged when continuing with headers fails, and logs', async () => {
    const log = vi.fn()
    const { session, pause } = fakeCdpSession()
    await propagateTraceContextViaCdp(
      session as CdpFetchSession,
      [ORIGIN],
      () => CONTEXT,
      log
    )
    session.send
      .mockRejectedValueOnce(new Error('bad header'))
      .mockResolvedValueOnce({})
    pause()
    await settle()
    expect(session.send).toHaveBeenLastCalledWith('Fetch.continueRequest', {
      requestId: 'f1'
    })
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('bad header')
    )
  })

  it('logs and does not throw when the retry fails too', async () => {
    const log = vi.fn()
    const { session, pause } = fakeCdpSession()
    await propagateTraceContextViaCdp(
      session as CdpFetchSession,
      [ORIGIN],
      () => CONTEXT,
      log
    )
    session.send.mockRejectedValue(new Error('request gone'))
    pause()
    await settle()
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('request gone')
    )
    expect(log).toHaveBeenCalledTimes(2)
  })

  it('stops by removing the listener and disabling Fetch, once', async () => {
    const { session } = fakeCdpSession()
    const stop = await propagateTraceContextViaCdp(
      session as CdpFetchSession,
      [ORIGIN],
      () => CONTEXT,
      vi.fn()
    )
    await stop()
    await stop()
    expect(session.off).toHaveBeenCalledTimes(1)
    expect(session.off).toHaveBeenCalledWith(
      'Fetch.requestPaused',
      session.on.mock.calls[0][1]
    )
    expect(
      session.send.mock.calls.filter(([m]) => m === 'Fetch.disable')
    ).toHaveLength(1)
  })

  it('with sessionGone, removes the listener without disabling Fetch', async () => {
    const { session } = fakeCdpSession()
    const stop = await propagateTraceContextViaCdp(
      session as CdpFetchSession,
      [ORIGIN],
      () => CONTEXT,
      vi.fn()
    )
    await stop({ sessionGone: true })
    expect(session.off).toHaveBeenCalledWith(
      'Fetch.requestPaused',
      session.on.mock.calls[0][1]
    )
    expect(
      session.send.mock.calls.filter(([m]) => m === 'Fetch.disable')
    ).toHaveLength(0)
  })

  it('logs and resolves when disabling Fetch fails', async () => {
    const log = vi.fn()
    const { session } = fakeCdpSession()
    const stop = await propagateTraceContextViaCdp(
      session as CdpFetchSession,
      [ORIGIN],
      () => CONTEXT,
      log
    )
    session.send.mockRejectedValueOnce(new Error('session gone'))
    await expect(stop()).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('session gone')
    )
  })

  it('adds no listener for a bad origin, and names it', async () => {
    const { session } = fakeCdpSession()
    await expect(
      propagateTraceContextViaCdp(
        session as CdpFetchSession,
        [ORIGIN, URL],
        () => CONTEXT,
        vi.fn()
      )
    ).rejects.toThrow(`"${URL}"`)
    expect(session.on).not.toHaveBeenCalled()
    expect(session.send).not.toHaveBeenCalled()
  })
})

describe('attemptTraceContext', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('samples an attempt when the run has no parent', async () => {
    vi.stubEnv('TRACEPARENT', '')
    const { attemptTraceContext } = await import('../src/trace-propagation.js')
    expect(attemptTraceContext({ traceId: TRACE_ID, spanId: SPAN_ID })).toEqual(
      CONTEXT
    )
  })

  it('takes the CI parent’s trace flags', async () => {
    vi.stubEnv('TRACEPARENT', `00-${TRACE_ID}-${SPAN_ID}-00`)
    const { attemptTraceContext } = await import('../src/trace-propagation.js')
    expect(
      attemptTraceContext({ traceId: TRACE_ID, spanId: SPAN_ID }).traceFlags
    ).toBe(0)
  })
})

describe('originPatterns', () => {
  it('maps http and https origins to protocol, hostname and the default port', () => {
    expect(
      originPatterns(['http://127.0.0.1', 'https://api.example.com'])
    ).toEqual([
      { type: 'pattern', protocol: 'http', hostname: '127.0.0.1', port: '80' },
      {
        type: 'pattern',
        protocol: 'https',
        hostname: 'api.example.com',
        port: '443'
      }
    ])
  })

  it('keeps an explicit port as a string, so an https origin with another port does not match 443', () => {
    expect(
      originPatterns(['http://127.0.0.1:5000', 'https://api.example.com:8443'])
    ).toEqual([
      {
        type: 'pattern',
        protocol: 'http',
        hostname: '127.0.0.1',
        port: '5000'
      },
      {
        type: 'pattern',
        protocol: 'https',
        hostname: 'api.example.com',
        port: '8443'
      }
    ])
  })

  it('brackets an IPv6 host, as the URL keeps it', () => {
    expect(originPatterns(['http://[::1]:5000'])).toEqual([
      { type: 'pattern', protocol: 'http', hostname: '[::1]', port: '5000' }
    ])
  })

  it('accepts a trailing slash as the root path', () => {
    expect(originPatterns(['https://app.test/'])).toEqual([
      { type: 'pattern', protocol: 'https', hostname: 'app.test', port: '443' }
    ])
  })

  it.each([
    ['https://app.test/api', 'path'],
    ['https://app.test/?q=1', 'query'],
    ['https://app.test/#top', 'hash'],
    ['https://app.test?q=1', 'query'],
    ['app.test', 'not a URL'],
    ['', 'not a URL']
  ])('rejects %j, naming the entry (%s)', (origin) => {
    expect(() => originPatterns([origin])).toThrow(`"${origin}"`)
  })
})
