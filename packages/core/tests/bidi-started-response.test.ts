import { describe, it, expect } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'
import { attachNetworkInspector, type BidiHandlerSinks } from '../src/bidi.js'
import {
  handleBidiFetchError,
  handleBidiRequestSent
} from '../src/bidi-network-events.js'
import {
  forgetStartedResponse,
  handleBidiResponseStarted,
  type StartedResponse
} from '../src/bidi-started-response.js'

function makeSinks() {
  const pushed: NetworkRequest[] = []
  const replacements: Array<{ id: string; entry: NetworkRequest }> = []
  const sinks: BidiHandlerSinks = {
    pushConsoleLog: () => {},
    pushNetworkRequest: (entry) => pushed.push(entry),
    replaceNetworkRequest: (id, entry) => replacements.push({ id, entry })
  }
  return { sinks, pushed, replacements }
}

const silentLog = () => {}

const scriptRequest = {
  request: { request: 'S1', url: 'https://x/app.v2.js', method: 'GET' },
  timestamp: 1,
  initiator: { type: 'parser' }
}
const scriptNotFound = {
  request: { request: 'S1', url: 'https://x/app.v2.js' },
  timestamp: 2,
  response: {
    status: 404,
    statusText: 'Not Found',
    mimeType: 'text/plain',
    headers: [
      { name: 'Content-Type', value: { type: 'string', value: 'text/plain' } }
    ]
  }
}
/** A long download the browser answered with 200 and was still loading. */
const slowDownload = {
  ...scriptNotFound,
  response: { status: 200, statusText: 'OK', mimeType: 'application/zip' }
}
/** A response that started and finished, for a request other than S1. */
const finishedResponse = (i: number) => ({
  request: { request: `R${i}` },
  response: { status: 200 }
})
const scriptAborted = {
  request: { request: 'S1' },
  timestamp: 3,
  errorText: 'net::ERR_ABORTED'
}

describe('a hop the browser answered and then gave up on', () => {
  it('keeps the answer’s status, headers and type beside the error', () => {
    const { sinks, replacements } = makeSinks()
    const rows = new Map<string, NetworkRequest>()
    const started = new Map<string, StartedResponse>()
    // Chrome 158 delivered responseStarted before the request's beforeRequestSent.
    handleBidiResponseStarted(scriptNotFound, started, silentLog)
    handleBidiRequestSent(scriptRequest, rows, sinks, silentLog)
    handleBidiFetchError(scriptAborted, rows, sinks, silentLog, started)
    expect(replacements.at(-1)?.entry).toMatchObject({
      id: 'S1',
      status: 404,
      statusText: 'Not Found',
      error: 'net::ERR_ABORTED',
      responseHeaders: { 'content-type': 'text/plain' }
    })
    expect(started.size).toBe(0)
  })

  it('closes a hop with no answer as status 0 with the error text', () => {
    const { sinks, replacements } = makeSinks()
    const rows = new Map<string, NetworkRequest>()
    const started = new Map<string, StartedResponse>()
    handleBidiRequestSent(scriptRequest, rows, sinks, silentLog)
    handleBidiFetchError(
      { ...scriptAborted, errorText: 'net::ERR_BLOCKED_BY_CLIENT' },
      rows,
      sinks,
      silentLog,
      started
    )
    expect(replacements.at(-1)?.entry).toMatchObject({
      status: 0,
      statusText: 'net::ERR_BLOCKED_BY_CLIENT',
      error: 'net::ERR_BLOCKED_BY_CLIENT'
    })
    expect(replacements.at(-1)?.entry.responseHeaders).toBeUndefined()
  })

  it('applies an answer only to the hop it names', () => {
    const { sinks, replacements } = makeSinks()
    const rows = new Map<string, NetworkRequest>()
    const started = new Map<string, StartedResponse>()
    handleBidiResponseStarted(
      { ...scriptNotFound, redirectCount: 1 },
      started,
      silentLog
    )
    handleBidiRequestSent(scriptRequest, rows, sinks, silentLog)
    handleBidiFetchError(scriptAborted, rows, sinks, silentLog, started)
    expect(replacements.at(-1)?.entry.status).toBe(0)
  })

  it('keeps no answer without a status, and only the latest 256', () => {
    const started = new Map<string, StartedResponse>()
    handleBidiResponseStarted(
      { request: { request: 'R0' }, response: { headers: [] } },
      started,
      silentLog
    )
    expect(started.size).toBe(0)
    for (let i = 0; i < 300; i++) {
      handleBidiResponseStarted(
        { request: { request: `R${i}` }, response: { status: 200 } },
        started,
        silentLog
      )
    }
    expect(started.size).toBe(256)
    expect(started.has('R0')).toBe(false)
    expect(started.has('R299')).toBe(true)
  })
})

describe('forgetStartedResponse', () => {
  it('frees only the hop a completed response names', () => {
    const started = new Map<string, StartedResponse>()
    handleBidiResponseStarted(slowDownload, started, silentLog)
    handleBidiResponseStarted(
      { ...finishedResponse(1), redirectCount: 1 },
      started,
      silentLog
    )
    handleBidiResponseStarted(finishedResponse(1), started, silentLog)
    forgetStartedResponse({ request: { request: 'R1' } }, started)
    forgetStartedResponse({ response: { status: 200 } }, started)
    expect([...started.keys()]).toEqual(['S1', 'R1#1'])
  })

  it('keeps a slow hop’s answer while finished ones come and go', () => {
    const { sinks, replacements } = makeSinks()
    const rows = new Map<string, NetworkRequest>()
    const started = new Map<string, StartedResponse>()
    handleBidiRequestSent(scriptRequest, rows, sinks, silentLog)
    handleBidiResponseStarted(slowDownload, started, silentLog)
    for (let i = 0; i < 300; i++) {
      handleBidiResponseStarted(finishedResponse(i), started, silentLog)
      forgetStartedResponse(finishedResponse(i), started)
    }
    handleBidiFetchError(scriptAborted, rows, sinks, silentLog, started)
    expect(replacements.at(-1)?.entry).toMatchObject({
      status: 200,
      error: 'net::ERR_ABORTED'
    })
    expect(started.size).toBe(0)
  })
})

describe('attachNetworkInspector reading responseStarted off the socket', () => {
  /** A selenium-webdriver inspector, whose socket carries every frame. */
  function fakeInspector({ refuseStarted = false } = {}) {
    const listeners: ((raw: unknown) => void)[] = []
    const subscribed: string[] = []
    const unused = async () => {
      throw new Error('the socket carries every event')
    }
    const inspector = {
      beforeRequestSent: unused,
      responseCompleted: unused,
      bidi: {
        subscribe: async (event: string | string[]) => {
          if (refuseStarted && event === 'network.responseStarted') {
            throw new Error('unknown event')
          }
          subscribed.push(...(Array.isArray(event) ? event : [event]))
        },
        socket: {
          on: (_event: 'message', listener: (raw: unknown) => void) => {
            listeners.push(listener)
          }
        }
      }
    }
    const deliver = (method: string, params: unknown) => {
      const raw = Buffer.from(JSON.stringify({ method, params }))
      listeners.forEach((listener) => listener(raw))
    }
    return { inspector, subscribed, deliver }
  }

  it('reports a 404 script Chrome stopped loading as 404', async () => {
    const { sinks, replacements } = makeSinks()
    const { inspector, subscribed, deliver } = fakeInspector()
    await attachNetworkInspector({}, async () => inspector, sinks, silentLog)
    expect(subscribed).toEqual([
      'network.beforeRequestSent',
      'network.responseCompleted',
      'network.responseStarted',
      'network.fetchError'
    ])
    deliver('network.responseStarted', scriptNotFound)
    deliver('network.beforeRequestSent', scriptRequest)
    deliver('network.fetchError', scriptAborted)
    expect(replacements.at(-1)?.entry).toMatchObject({
      status: 404,
      error: 'net::ERR_ABORTED'
    })
  })

  it('keeps a slow download’s answer after hundreds of other responses finish', async () => {
    const { sinks, replacements } = makeSinks()
    const { inspector, deliver } = fakeInspector()
    await attachNetworkInspector({}, async () => inspector, sinks, silentLog)
    deliver('network.beforeRequestSent', scriptRequest)
    deliver('network.responseStarted', slowDownload)
    for (let i = 0; i < 300; i++) {
      deliver('network.responseStarted', finishedResponse(i))
      deliver('network.responseCompleted', finishedResponse(i))
    }
    deliver('network.fetchError', scriptAborted)
    expect(replacements.at(-1)?.entry).toMatchObject({
      id: 'S1',
      status: 200,
      error: 'net::ERR_ABORTED'
    })
  })

  it('keeps what a request was for, which selenium-webdriver drops', async () => {
    const { sinks, pushed } = makeSinks()
    const { inspector, deliver } = fakeInspector()
    await attachNetworkInspector({}, async () => inspector, sinks, silentLog)
    deliver('network.beforeRequestSent', {
      ...scriptRequest,
      request: { ...scriptRequest.request, destination: 'script' }
    })
    expect(pushed[0]?.destination).toBe('script')
  })

  it('still closes failures as status 0 when responseStarted is refused', async () => {
    const warnings: string[] = []
    const { sinks, replacements } = makeSinks()
    const { inspector, subscribed, deliver } = fakeInspector({
      refuseStarted: true
    })
    const attached = await attachNetworkInspector(
      {},
      async () => inspector,
      sinks,
      (level, message) => level === 'warn' && warnings.push(message)
    )
    expect(attached).toBe(true)
    expect(subscribed).not.toContain('network.responseStarted')
    expect(warnings.join('\n')).toContain('network.responseStarted unavailable')
    deliver('network.beforeRequestSent', scriptRequest)
    deliver('network.fetchError', scriptAborted)
    expect(replacements.at(-1)?.entry).toMatchObject({
      status: 0,
      error: 'net::ERR_ABORTED'
    })
  })
})
