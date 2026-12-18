import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TestTraceContext } from '@wdio/devtools-shared'

import type { BidiHeader, BlockedRequest } from '../src/network-replay-bidi.js'
import {
  propagateTraceContext,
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

function fakeTransport(intercept = 'i1') {
  let listener: (request: BlockedRequest) => void = () => {}
  const transport = {
    addIntercept: vi.fn(async () => intercept),
    onBlockedRequest: vi.fn((cb: (request: BlockedRequest) => void) => {
      listener = cb
    }),
    continueRequest: vi.fn(async () => ({}))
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('propagateTraceContext', () => {
  it('continues a held request with its own headers plus the attempt’s traceparent', async () => {
    const log = vi.fn()
    const { transport, hold } = fakeTransport()
    await propagateTraceContext(
      transport as PropagationTransport,
      [URL],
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
      [URL],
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
      [URL],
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
      [URL],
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
      [URL],
      () => CONTEXT,
      vi.fn()
    )
    hold({ intercepts: ['someone-else'] })
    await settle()
    expect(transport.continueRequest).not.toHaveBeenCalled()
  })

  it('passes each URL as a BiDi string pattern on one intercept', async () => {
    const { transport } = fakeTransport()
    await propagateTraceContext(
      transport as PropagationTransport,
      [URL, 'https://cdn.test/app.js'],
      () => CONTEXT,
      vi.fn()
    )
    expect(transport.addIntercept).toHaveBeenCalledWith({
      phases: ['beforeRequestSent'],
      urlPatterns: [
        { type: 'string', pattern: URL },
        { type: 'string', pattern: 'https://cdn.test/app.js' }
      ]
    })
  })

  it('continues unchanged and logs when the context read throws', async () => {
    const log = vi.fn()
    const { transport, hold } = fakeTransport()
    await propagateTraceContext(
      transport as PropagationTransport,
      [URL],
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
      [URL],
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
      [URL],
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
