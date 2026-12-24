import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { BIDI_SETUP_TIMEOUT_MS } from '../src/capture-call-guard.js'
import {
  debuggerAddressOf,
  pageLoadTransport
} from '../src/page-load-intercept.js'
import {
  NetworkReplaySession,
  type BlockedRequest
} from '../src/network-replay.js'
import { REUSE_ENV, type RecordedRequest } from '@wdio/devtools-shared'

const LOGIN = 'https://site.test/login?next=*'

/** A browser's DevTools address: answers its version and every command, and lets the test send events. */
let http: Server
let page: WebSocket
let commands: { method: string; params: Record<string, unknown> }[]
let capabilities: object
let recording: object
/** A command the browser never answers. */
let ignored: string | undefined

beforeEach(async () => {
  commands = []
  ignored = undefined
  http = createServer((req, res) => {
    const { port } = http.address() as AddressInfo
    if (!req.url?.startsWith('/json')) {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(recording))
      return
    }
    res.end(
      JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/browser` })
    )
  })
  new WebSocketServer({ server: http }).on('connection', (socket) => {
    page = socket
    socket.on('message', (raw) => {
      const { id, method, params } = JSON.parse(String(raw))
      commands.push({ method, params })
      if (method === ignored) {
        return
      }
      socket.send(
        JSON.stringify(
          params.requestId === 'gone'
            ? { id, error: { message: 'Invalid InterceptionId.' } }
            : { id, result: {} }
        )
      )
    })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address() as AddressInfo
  capabilities = {
    'goog:chromeOptions': { debuggerAddress: `127.0.0.1:${port}` }
  }
})

afterEach(() => {
  page?.terminate()
  http.close()
})

const paused = (params: object) =>
  page.send(
    JSON.stringify({
      method: 'Fetch.requestPaused',
      params: { request: { url: LOGIN, method: 'GET' }, ...params }
    })
  )

describe('pageLoadTransport', () => {
  it('holds exactly the recorded documents, whichever tab asks', async () => {
    const transport = await pageLoadTransport(capabilities, [LOGIN])
    await transport!.addIntercept({} as never)
    expect(commands).toEqual([
      {
        method: 'Fetch.enable',
        params: {
          patterns: [
            {
              urlPattern: 'https://site.test/login\\?next=\\*',
              resourceType: 'Document',
              requestStage: 'Request'
            }
          ]
        }
      }
    ])
  })

  it("names each hop of a redirect by BiDi's row for it", async () => {
    const transport = await pageLoadTransport(capabilities, [LOGIN])
    await transport!.addIntercept({} as never)
    const held: BlockedRequest[] = []
    transport!.onBlockedRequest((blocked) => held.push(blocked))
    paused({ requestId: 'a', networkId: 'n1' })
    paused({ requestId: 'b', networkId: 'n1', redirectedRequestId: 'a' })
    paused({ requestId: 'c', networkId: 'n2' })
    await vi.waitFor(() => expect(held).toHaveLength(3))
    expect(held.map(({ request, rowId }) => [request, rowId])).toEqual([
      ['a', 'n1'],
      ['b', 'n1#1'],
      ['c', 'n2']
    ])
    expect(held.every(({ navigation }) => navigation)).toBe(true)
  })

  it('answers with the recorded status, headers and body', async () => {
    const transport = await pageLoadTransport(capabilities, [LOGIN])
    await transport!.provideResponse({
      request: 'a',
      statusCode: 303,
      headers: [
        { name: 'Location', value: { type: 'string', value: '/login' } }
      ],
      body: { type: 'string', value: 'é' }
    })
    expect(commands.at(-1)).toEqual({
      method: 'Fetch.fulfillRequest',
      params: {
        requestId: 'a',
        responseCode: 303,
        responseHeaders: [{ name: 'Location', value: '/login' }],
        body: 'w6k='
      }
    })
  })

  it('reports an answer the browser refuses', async () => {
    const transport = await pageLoadTransport(capabilities, [LOGIN])
    await expect(transport!.continueRequest('gone')).rejects.toThrow(
      'Invalid InterceptionId.'
    )
  })

  it('needs a browser with a DevTools address', async () => {
    expect(
      await pageLoadTransport({ browserName: 'chrome' }, [LOGIN])
    ).toBeUndefined()
    expect(
      debuggerAddressOf({ 'ms:edgeOptions': { debuggerAddress: 'h:1' } })
    ).toBe('h:1')
  })

  it("asks a grid for its own address, unless it answers BiDi there, since the debugger's is the node's", () => {
    const local = { 'goog:chromeOptions': { debuggerAddress: 'localhost:9' } }
    expect(debuggerAddressOf({ ...local, 'se:cdp': 'ws://grid/cdp' })).toBe(
      'ws://grid/cdp'
    )
    expect(
      debuggerAddressOf({
        ...local,
        'se:cdp': 'ws://grid/one',
        webSocketUrl: 'ws://grid/one'
      })
    ).toBe('localhost:9')
  })
})

describe('a replayed Chrome session', () => {
  const log = vi.fn()
  const loaded = { method: 'GET', url: LOGIN, pageLoad: true } as const
  const kept = {
    ...loaded,
    occurrence: 0,
    status: 200,
    headers: {},
    body: '<p>'
  }
  const start = async (
    requests: RecordedRequest[],
    responses: object[] = [kept]
  ) => {
    recording = { testUid: 'spec::test', responses, requests }
    vi.stubEnv(REUSE_ENV.REPLAY_FROM, 'spec::test')
    vi.stubEnv(REUSE_ENV.HOST, '127.0.0.1')
    vi.stubEnv(REUSE_ENV.PORT, String((http.address() as AddressInfo).port))
    const session = new NetworkReplaySession()
    const responder = await session.start(async () => undefined, log, true, {
      browserName: 'chrome',
      ...capabilities
    })
    return { session, responder: responder! }
  }
  const sent = (method: string) =>
    commands.filter((command) => command.method === method)

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('answers a recorded page load, lets one more through and says so, and lets go when stopped', async () => {
    const { session, responder } = await start([loaded])
    paused({ requestId: 'a', networkId: 'n1' })
    paused({ requestId: 'b', networkId: 'n2' })
    await vi.waitFor(() =>
      expect(sent('Fetch.continueRequest')).toHaveLength(1)
    )
    expect(sent('Fetch.fulfillRequest')).toHaveLength(1)
    expect(sent('Fetch.continueRequest')[0].params.requestId).toBe('b')
    expect(responder.takeCounts()).toMatchObject({
      served: 1,
      unserved: [`GET ${LOGIN}`]
    })
    await session.stop(log)
    await vi.waitFor(() => expect(page.readyState).toBe(page.CLOSED))
  })

  it('holds a page the recording could not keep, only to say the server answered it', async () => {
    const { session, responder } = await start(
      [{ ...loaded, unkept: true }],
      []
    )
    paused({ requestId: 'a', networkId: 'n1' })
    await vi.waitFor(() =>
      expect(sent('Fetch.continueRequest')).toHaveLength(1)
    )
    expect(responder.takeCounts()).toMatchObject({
      served: 0,
      unserved: [`GET ${LOGIN}`]
    })
    await session.stop(log)
  })

  it('closes a browser that does not answer in time, so no page load stays held, and says so', async () => {
    ignored = 'Fetch.enable'
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const started = start([loaded])
    await vi.waitFor(() => expect(sent('Fetch.enable')).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(BIDI_SETUP_TIMEOUT_MS)
    const { session, responder } = await started
    vi.useRealTimers()
    expect(responder.takeCounts().notIntercepted).toContain('timed out')
    await vi.waitFor(() => expect(page.readyState).toBe(page.CLOSED))
    await session.stop(log)
  })
})
