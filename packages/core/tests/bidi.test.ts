import { describe, it, expect, vi } from 'vitest'
import {
  arrayHeadersToObject,
  buildBidiSinks,
  type BidiSinkTarget,
  loadSeleniumSubmodule,
  handleBidiConsoleEntry,
  handleBidiJsException,
  attachNetworkInspector,
  fromRemoteValue,
  type BidiHandlerSinks
} from '../src/bidi.js'
import {
  handleBidiFetchError,
  handleBidiRequestSent,
  handleBidiResponseCompleted
} from '../src/bidi-network-events.js'
import { attachBidiHandlers } from '../src/bidi-attach.js'
import type { NetworkRequest } from '@wdio/devtools-shared'
import { CaptureCallGuard } from '../src/capture-call-guard.js'
import { PageBodies } from '../src/page-bodies.js'
import { ReplayedRequests } from '../src/replayed-requests.js'

function makeSinks() {
  const consoleLogs: any[] = []
  const networkRequests: any[] = []
  const replacements: Array<{ id: string; entry: NetworkRequest }> = []
  const sinks: BidiHandlerSinks = {
    pushConsoleLog: (e) => consoleLogs.push(e),
    pushNetworkRequest: (e) => networkRequests.push(e),
    replaceNetworkRequest: (id, entry) => replacements.push({ id, entry })
  }
  return { sinks, consoleLogs, networkRequests, replacements }
}

const silentLog = () => {}

describe('arrayHeadersToObject', () => {
  it('flattens BiDi { name, value: string } headers to a lowercased dict', () => {
    expect(
      arrayHeadersToObject([
        { name: 'Content-Type', value: 'application/json' },
        { name: 'X-Foo', value: 'bar' }
      ])
    ).toEqual({ 'content-type': 'application/json', 'x-foo': 'bar' })
  })

  it('unwraps { value: { value: string } } shape (BiDi sometimes wraps)', () => {
    expect(
      arrayHeadersToObject([
        { name: 'Accept', value: { type: 'string', value: 'text/html' } }
      ])
    ).toEqual({ accept: 'text/html' })
  })

  it('falls back to JSON.stringify when value is neither string nor wrapped string', () => {
    expect(
      arrayHeadersToObject([
        { name: 'X-Weird', value: { type: 'object' } as unknown as string }
      ])
    ).toEqual({ 'x-weird': '{"type":"object"}' })
  })

  it('returns undefined for non-array input + skips entries with empty names', () => {
    expect(arrayHeadersToObject(undefined)).toBeUndefined()
    expect(arrayHeadersToObject('not-an-array')).toBeUndefined()
    expect(
      arrayHeadersToObject([
        { name: '', value: 'skipped' },
        { name: 'kept', value: 'v' }
      ])
    ).toEqual({ kept: 'v' })
  })
})

describe('loadSeleniumSubmodule', () => {
  it('returns null for a submodule that does not exist anywhere', () => {
    expect(
      loadSeleniumSubmodule('definitely/not/a/real/submodule-xyz123')
    ).toBeNull()
  })
})

describe('handleBidiConsoleEntry', () => {
  it('pushes a console-log entry with the chrome-mapped level and text', () => {
    const { sinks, consoleLogs } = makeSinks()
    handleBidiConsoleEntry(
      { level: 'WARNING', text: 'careful', timestamp: 1700 },
      sinks,
      silentLog
    )
    expect(consoleLogs).toHaveLength(1)
    expect(consoleLogs[0].timestamp).toBe(1700)
    expect(consoleLogs[0].type).toBe('warn')
    expect(consoleLogs[0].args).toEqual(['careful'])
    expect(consoleLogs[0].source).toBe('browser')
  })

  it("keeps each argument's value and the browser's time from a selenium-webdriver entry", () => {
    // selenium-webdriver's ConsoleLogEntry names the field timeStamp; its text flattens objects to "Object(2)".
    const { sinks, consoleLogs } = makeSinks()
    handleBidiConsoleEntry(
      {
        level: 'info',
        text: 'user Object(2) Array(2) null 3 node',
        timeStamp: 1700,
        args: [
          { type: 'string', value: 'user' },
          {
            type: 'object',
            value: [
              ['id', { type: 'number', value: 7 }],
              [
                'nested',
                {
                  type: 'object',
                  value: [
                    [
                      'a',
                      {
                        type: 'array',
                        value: [
                          { type: 'number', value: 1 },
                          {
                            type: 'object',
                            value: [['b', { type: 'number', value: 2 }]]
                          }
                        ]
                      }
                    ]
                  ]
                }
              ]
            ]
          },
          {
            type: 'array',
            value: [
              { type: 'number', value: 1 },
              { type: 'number', value: 2 }
            ]
          },
          { type: 'null' },
          { type: 'number', value: 3 },
          { type: 'node', sharedId: 'n1', value: { localName: 'body' } }
        ]
      },
      sinks,
      silentLog
    )
    expect(consoleLogs[0].timestamp).toBe(1700)
    expect(consoleLogs[0].args).toEqual([
      'user',
      { id: 7, nested: { a: [1, { b: 2 }] } },
      [1, 2],
      null,
      3,
      '[node]'
    ])
  })

  it('falls back to the entry.type when level is absent', () => {
    const { sinks, consoleLogs } = makeSinks()
    handleBidiConsoleEntry(
      { type: 'SEVERE', message: 'oops' },
      sinks,
      silentLog
    )
    expect(consoleLogs[0].type).toBe('error')
    expect(consoleLogs[0].args).toEqual(['oops'])
  })

  it('defaults to "info" and current time when nothing is set', () => {
    const { sinks, consoleLogs } = makeSinks()
    handleBidiConsoleEntry({}, sinks, silentLog)
    expect(consoleLogs[0].type).toBe('info')
    expect(consoleLogs[0].timestamp).toBeGreaterThan(0)
    expect(consoleLogs[0].args).toEqual([''])
  })

  it('reports a warning when the sink throws', () => {
    const sinks: BidiHandlerSinks = {
      pushConsoleLog: () => {
        throw new Error('sink broke')
      },
      pushNetworkRequest: () => {},
      replaceNetworkRequest: () => {}
    }
    const logs: Array<[string, string]> = []
    handleBidiConsoleEntry({ text: 'x' }, sinks, (lvl, msg) =>
      logs.push([lvl, msg])
    )
    expect(logs.some(([lvl, msg]) => lvl === 'warn' && /threw/.test(msg))).toBe(
      true
    )
  })
})

describe('fromRemoteValue', () => {
  it('turns the BiDi value types into what the page logged, sendable as JSON', () => {
    expect(
      [
        { type: 'undefined' },
        { type: 'boolean', value: true },
        { type: 'number', value: 'NaN' },
        { type: 'number', value: '-Infinity' },
        { type: 'bigint', value: '9007199254740993' },
        { type: 'date', value: '2026-12-18T00:00:00.000Z' },
        { type: 'regexp', value: { pattern: 'a+', flags: 'g' } },
        { type: 'set', value: [{ type: 'string', value: 's' }] },
        {
          type: 'map',
          value: [
            [
              { type: 'number', value: 1 },
              { type: 'string', value: 'one' }
            ]
          ]
        },
        { type: 'object', internalId: 'seen-before' },
        { type: 'function' }
      ].map(fromRemoteValue)
    ).toEqual([
      undefined,
      true,
      NaN,
      -Infinity,
      '9007199254740993n',
      '2026-12-18T00:00:00.000Z',
      '/a+/g',
      ['s'],
      { 1: 'one' },
      '[object]',
      '[function]'
    ])
  })
})

describe('handleBidiJsException', () => {
  it('logs a JS-error notice and pushes a "browser console" error entry', () => {
    const { sinks, consoleLogs } = makeSinks()
    const logs: Array<[string, string]> = []
    handleBidiJsException(
      { text: 'TypeError: x is undefined' },
      sinks,
      (lvl, msg) => logs.push([lvl, msg])
    )
    expect(consoleLogs).toHaveLength(1)
    expect(consoleLogs[0].type).toBe('error')
    expect(consoleLogs[0].args[0]).toBe('TypeError: x is undefined')
    expect(logs.some(([, msg]) => msg.includes('JS error in page'))).toBe(true)
  })

  it('truncates long messages with an ellipsis in the warn line', () => {
    const long = 'x'.repeat(500)
    const logs: Array<[string, string]> = []
    handleBidiJsException({ text: long }, makeSinks().sinks, (lvl, msg) =>
      logs.push([lvl, msg])
    )
    const warning = logs.find(([, msg]) => msg.includes('JS error'))![1]
    expect(warning).toContain('…')
    expect(warning.length).toBeLessThan(500)
  })

  it('stringifies the raw value when neither text nor message is present', () => {
    const { sinks, consoleLogs } = makeSinks()
    handleBidiJsException('plain string', sinks, silentLog)
    expect(consoleLogs[0].args[0]).toBe('plain string')
  })
})

describe('handleBidiRequestSent', () => {
  it('records a pending request and pushes to the sink', () => {
    const { sinks, networkRequests } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent(
      {
        request: {
          request: 'req-1',
          url: 'https://api.example.com/users',
          method: 'GET',
          headers: [{ name: 'Accept', value: 'application/json' }]
        },
        timestamp: 1234
      },
      pending,
      sinks,
      silentLog
    )
    expect(networkRequests).toHaveLength(1)
    expect(networkRequests[0].url).toBe('https://api.example.com/users')
    expect(networkRequests[0].method).toBe('GET')
    expect(networkRequests[0].requestHeaders).toEqual({
      accept: 'application/json'
    })
    expect(pending.has('req-1')).toBe(true)
    // The browser's own clock, which the trace writer matches page-resource reads on.
    expect(networkRequests[0].wallTime).toBe(1234)
  })

  it('skips emission when no requestId is present', () => {
    const { sinks, networkRequests } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent({}, pending, sinks, silentLog)
    expect(networkRequests).toHaveLength(0)
    expect(pending.size).toBe(0)
  })

  it('defaults method to GET when not supplied', () => {
    const { sinks, networkRequests } = makeSinks()
    handleBidiRequestSent(
      { request: { request: 'r', url: 'https://x.test/' } },
      new Map(),
      sinks,
      silentLog
    )
    expect(networkRequests[0].method).toBe('GET')
  })
})

describe('handleBidiResponseCompleted', () => {
  it('replaces the matching pending entry with status + headers + size', () => {
    const { sinks, networkRequests, replacements } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent(
      {
        request: {
          request: 'req-2',
          url: 'https://api.example.com/x',
          method: 'POST'
        },
        timestamp: 100
      },
      pending,
      sinks,
      silentLog
    )
    handleBidiResponseCompleted(
      {
        request: { request: 'req-2' },
        timestamp: 350,
        response: {
          status: 201,
          statusText: 'Created',
          headers: [{ name: 'Content-Type', value: 'application/json' }],
          mimeType: 'application/json',
          bytesReceived: 1024
        }
      },
      pending,
      sinks,
      silentLog
    )
    expect(replacements).toHaveLength(1)
    expect(replacements[0].id).toBe('req-2')
    expect(replacements[0].entry.status).toBe(201)
    expect(replacements[0].entry.statusText).toBe('Created')
    expect(replacements[0].entry.size).toBe(1024)
    // pending entry is consumed
    // Kept: a redirect hop or a late failure for this id continues the row.
    expect(pending.has('req-2')).toBe(true)
    // pushNetworkRequest fired during requestSent, replaceNetworkRequest on completion
    expect(networkRequests).toHaveLength(1)
  })

  it('derives duration from FetchTimingInfo even when event timestamps are identical (batched delivery)', () => {
    const { sinks, replacements } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    // Both events share timestamp 500 — as happens when BiDi delivers them in
    // one tick. The timestamp diff is 0, but the timings give the real duration
    // (responseEnd - requestTime), anchored to the start time.
    const timings = { requestTime: 0, responseEnd: 150 }
    handleBidiRequestSent(
      {
        request: {
          request: 'req-t',
          url: 'https://x/a',
          method: 'GET',
          timings
        },
        timestamp: 500
      },
      pending,
      sinks,
      silentLog
    )
    handleBidiResponseCompleted(
      {
        request: { request: 'req-t', timings },
        timestamp: 500,
        response: { status: 200 }
      },
      pending,
      sinks,
      silentLog
    )
    const entry = replacements[0].entry
    expect(entry.startTime).toBe(500) // beforeRequestSent event timestamp
    expect(entry.time).toBe(150) // responseEnd - requestTime
    expect(entry.endTime).toBe(650) // startTime + duration
  })

  it('is a no-op when the requestId is not in the pending map', () => {
    const { sinks, replacements } = makeSinks()
    handleBidiResponseCompleted(
      { request: { request: 'unknown' }, response: {} },
      new Map(),
      sinks,
      silentLog
    )
    expect(replacements).toHaveLength(0)
  })
})

describe('handleBidi* under selenium-webdriver dispatch', () => {
  // selenium-webdriver's NetworkInspector hands every network event to every
  // subscriber's callback, so each handler also receives the other's events.
  const requestEvent = {
    request: { request: 'R1', url: 'https://x/', method: 'GET', headers: [] },
    timestamp: 1,
    initiator: { type: 'other' }
  }
  const responseEvent = {
    request: { request: 'R1', url: 'https://x/', method: 'GET', headers: [] },
    timestamp: 2,
    response: {
      status: 200,
      headers: [{ name: 'content-type', value: 'text/html' }]
    }
  }

  it('ignores a response event delivered to the request handler', () => {
    const { sinks, networkRequests } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent(responseEvent, pending, sinks, silentLog)
    expect(networkRequests).toEqual([])
    expect(pending.size).toBe(0)
  })

  it('ignores a request event delivered to the response handler', () => {
    const { sinks, replacements } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent(requestEvent, pending, sinks, silentLog)
    handleBidiResponseCompleted(requestEvent, pending, sinks, silentLog)
    expect(replacements).toEqual([])
    expect(pending.has('R1')).toBe(true)
  })

  it('leaves one row per request when both handlers see both events', () => {
    // The sequence as the inspector delivers it: every event to every handler.
    const { sinks, networkRequests, replacements } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    for (const event of [requestEvent, responseEvent]) {
      handleBidiRequestSent(event, pending, sinks, silentLog)
      handleBidiResponseCompleted(event, pending, sinks, silentLog)
    }
    expect(networkRequests).toHaveLength(1)
    expect(replacements).toHaveLength(1)
    expect(replacements[0]).toMatchObject({
      id: 'R1',
      entry: { id: 'R1', status: 200 }
    })
    expect(pending.size).toBe(1)
  })

  it('ignores a failure event delivered to the request handler', () => {
    const { sinks, networkRequests, replacements } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent(requestEvent, pending, sinks, silentLog)
    handleBidiRequestSent(
      {
        request: { request: 'R1' },
        timestamp: 3,
        errorText: 'net::ERR_BLOCKED'
      },
      pending,
      sinks,
      silentLog
    )
    expect(networkRequests).toHaveLength(1)
    expect(replacements).toEqual([])
  })

  it('lists a redirect hop as a row of its own beside the hop it followed', () => {
    const { sinks, networkRequests, replacements } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent(requestEvent, pending, sinks, silentLog)
    handleBidiRequestSent(
      {
        ...requestEvent,
        request: { ...requestEvent.request, url: 'https://x/moved' },
        redirectCount: 1
      },
      pending,
      sinks,
      silentLog
    )
    expect(networkRequests.map((row) => [row.id, row.url])).toEqual([
      ['R1', 'https://x/'],
      ['R1#1', 'https://x/moved']
    ])
    expect(replacements).toEqual([])
  })

  // A form submit: the POST answers 303, then the browser loads the page it names under the same request id.
  it('keeps a form POST and its 303 beside the page it redirected to, each closed on its own answer', () => {
    const { sinks, networkRequests, replacements } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent(
      {
        ...requestEvent,
        request: {
          ...requestEvent.request,
          url: 'https://x/authenticate',
          method: 'POST'
        }
      },
      pending,
      sinks,
      silentLog
    )
    handleBidiResponseCompleted(
      { ...responseEvent, response: { status: 303, headers: [] } },
      pending,
      sinks,
      silentLog
    )
    handleBidiRequestSent(
      {
        ...requestEvent,
        request: { ...requestEvent.request, url: 'https://x/secure' },
        timestamp: 5,
        redirectCount: 1
      },
      pending,
      sinks,
      silentLog
    )
    handleBidiResponseCompleted(
      { ...responseEvent, timestamp: 7, redirectCount: 1 },
      pending,
      sinks,
      silentLog
    )
    expect(networkRequests.map((row) => row.id)).toEqual(['R1', 'R1#1'])
    expect(
      replacements.map(({ id, entry }) => [
        id,
        entry.method,
        entry.url,
        entry.status
      ])
    ).toEqual([
      ['R1', 'POST', 'https://x/authenticate', 303],
      ['R1#1', 'GET', 'https://x/secure', 200]
    ])
    expect(replacements[1]?.entry.startTime).toBe(5)
  })

  it('closes each hop on its own answer when the next hop is sent before the last one is answered', () => {
    const { sinks, networkRequests, replacements } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent(
      { ...requestEvent, request: { ...requestEvent.request, method: 'POST' } },
      pending,
      sinks,
      silentLog
    )
    handleBidiRequestSent(
      { ...requestEvent, timestamp: 5, redirectCount: 1 },
      pending,
      sinks,
      silentLog
    )
    handleBidiResponseCompleted(
      {
        ...responseEvent,
        redirectCount: 0,
        response: { status: 303, headers: [] }
      },
      pending,
      sinks,
      silentLog
    )
    handleBidiResponseCompleted(
      { ...responseEvent, redirectCount: 1 },
      pending,
      sinks,
      silentLog
    )
    expect(networkRequests.map((row) => row.id)).toEqual(['R1', 'R1#1'])
    expect(
      replacements.map(({ id, entry }) => [id, entry.method, entry.status])
    ).toEqual([
      ['R1', 'POST', 303],
      ['R1#1', 'GET', 200]
    ])
  })

  it('keeps one row per chain for a driver whose events carry no redirectCount', () => {
    const { sinks, networkRequests, replacements } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent(requestEvent, pending, sinks, silentLog)
    handleBidiRequestSent(
      {
        ...requestEvent,
        request: { ...requestEvent.request, url: 'https://x/secure' }
      },
      pending,
      sinks,
      silentLog
    )
    handleBidiResponseCompleted(responseEvent, pending, sinks, silentLog)
    expect(networkRequests).toHaveLength(1)
    expect(replacements.at(-1)?.entry).toMatchObject({
      id: 'R1',
      url: 'https://x/secure',
      status: 200
    })
  })

  it('replaces the row when the same hop is sent again, keeping its clock', () => {
    const { sinks, networkRequests, replacements } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent(requestEvent, pending, sinks, silentLog)
    handleBidiRequestSent(
      { ...requestEvent, timestamp: 9 },
      pending,
      sinks,
      silentLog
    )
    expect(networkRequests).toHaveLength(1)
    expect(replacements).toEqual([
      { id: 'R1', entry: expect.objectContaining({ startTime: 1 }) }
    ])
  })

  it('closes a request the browser gave up on as a failure, not a pending row', () => {
    const { sinks, replacements } = makeSinks()
    const pending = new Map<string, NetworkRequest>()
    handleBidiRequestSent(requestEvent, pending, sinks, silentLog)
    handleBidiFetchError(
      {
        request: { request: 'R1' },
        timestamp: 3,
        errorText: 'net::ERR_BLOCKED'
      },
      pending,
      sinks,
      silentLog
    )
    expect(replacements).toHaveLength(1)
    expect(replacements[0].entry).toMatchObject({
      id: 'R1',
      status: 0,
      statusText: 'net::ERR_BLOCKED',
      error: 'net::ERR_BLOCKED'
    })
    expect(pending.size).toBe(1)
  })

  it('ignores a failure for a request it never saw', () => {
    const { sinks, replacements } = makeSinks()
    handleBidiFetchError(
      { request: { request: 'R9' }, errorText: 'net::ERR_BLOCKED' },
      new Map(),
      sinks,
      silentLog
    )
    expect(replacements).toEqual([])
  })
})

describe('attachNetworkInspector and the socket it reads failures from', () => {
  /** A selenium-webdriver inspector: callbacks per event, and the BiDi
   *  connection it subscribed on, whose socket carries every frame. */
  function fakeInspector({ refuse = false } = {}) {
    const callbacks: Record<string, (e: unknown) => void> = {}
    const listeners: ((raw: unknown) => void)[] = []
    const subscribed: string[] = []
    const inspector = {
      beforeRequestSent: async (cb: (e: unknown) => void) => {
        callbacks.request = cb
      },
      responseCompleted: async (cb: (e: unknown) => void) => {
        callbacks.response = cb
      },
      bidi: {
        subscribe: async (events: string | string[]) => {
          if (refuse) {
            throw new Error('unknown event')
          }
          subscribed.push(...(Array.isArray(events) ? events : [events]))
        },
        socket: {
          on: (_event: 'message', listener: (raw: unknown) => void) => {
            listeners.push(listener)
          }
        }
      }
    }
    const raw = (text: string) =>
      listeners.forEach((listener) => listener(Buffer.from(text)))
    const frame = (method: string, params: unknown) =>
      raw(JSON.stringify({ method, params }))
    return { inspector, callbacks, subscribed, frame, raw }
  }

  it('closes a request the browser gave up on through the socket', async () => {
    const { sinks, replacements } = makeSinks()
    const { inspector, callbacks, subscribed, frame } = fakeInspector()
    const attached = await attachNetworkInspector(
      {},
      async () => inspector,
      sinks,
      silentLog
    )
    expect(attached).toBe(true)
    expect(subscribed).toEqual([
      'network.responseStarted',
      'network.fetchError'
    ])
    callbacks.request({
      request: { request: 'R1', url: 'https://x/beacon', method: 'GET' },
      timestamp: 1,
      initiator: { type: 'other' }
    })
    frame('network.fetchError', {
      request: { request: 'R1' },
      timestamp: 2,
      errorText: 'net::ERR_BLOCKED_BY_CLIENT'
    })
    expect(replacements).toHaveLength(1)
    expect(replacements[0].entry).toMatchObject({
      status: 0,
      error: 'net::ERR_BLOCKED_BY_CLIENT'
    })
  })

  it('reads only failure frames off the socket, and only JSON ones', async () => {
    const { sinks, networkRequests, replacements } = makeSinks()
    const { inspector, callbacks, frame, raw } = fakeInspector()
    await attachNetworkInspector({}, async () => inspector, sinks, silentLog)
    callbacks.request({
      request: { request: 'R1', url: 'https://x/', method: 'GET' },
      timestamp: 1,
      initiator: { type: 'other' }
    })
    frame('network.responseCompleted', {
      request: { request: 'R1' },
      response: { status: 200, headers: [] }
    })
    expect(() => raw('not json')).not.toThrow()
    expect(replacements).toEqual([])
    expect(networkRequests).toHaveLength(1)
  })

  it('stays attached when the browser refuses the failure subscription', async () => {
    const warnings: string[] = []
    const { sinks, networkRequests } = makeSinks()
    const { inspector, callbacks } = fakeInspector({ refuse: true })
    const attached = await attachNetworkInspector(
      {},
      async () => inspector,
      sinks,
      (level, message) => level === 'warn' && warnings.push(message)
    )
    expect(attached).toBe(true)
    expect(warnings.join('\n')).toContain('network.fetchError unavailable')
    callbacks.request({
      request: { request: 'R1', url: 'https://x/', method: 'GET' },
      timestamp: 1,
      initiator: { type: 'other' }
    })
    expect(networkRequests).toHaveLength(1)
  })
})

describe('attachBidiHandlers — graceful degradation', () => {
  // Two real-world failure modes the function must handle without crashing:
  //   (a) submodules unresolvable → "not available" notice, returns false
  //   (b) submodules load but driver is fake / pre-BiDi → attach attempt
  //       throws inside the factory, caught + logged as "attach failed",
  //       returns false
  // selenium-webdriver IS installed in this workspace, so we exercise (b).
  it('returns false and never throws when the driver is not BiDi-capable', async () => {
    const sinks: BidiHandlerSinks = {
      pushConsoleLog: () => {},
      pushNetworkRequest: () => {},
      replaceNetworkRequest: () => {}
    }
    const logs: Array<[string, string]> = []
    const ok = await attachBidiHandlers(
      {},
      sinks,
      (lvl, msg) => logs.push([lvl, msg]),
      new CaptureCallGuard(
        () => undefined,
        () => {}
      )
    )
    expect(ok).toBe(false)
    // Either the submodule was missing OR the inspector attach threw —
    // both produce a notice via the onLog hook.
    const noticed = logs.some(
      ([, msg]) =>
        msg.includes('not available') || msg.includes('attach failed')
    )
    expect(noticed).toBe(true)
  })
})

describe('attachNetworkInspector with an inspector that has a fetchError hook', () => {
  const requestEventFor = (id: string) => ({
    request: { request: id, url: `https://x/${id}`, method: 'GET' },
    timestamp: 1,
    initiator: { type: 'other' }
  })

  it('subscribes failures through the hook, not the socket', async () => {
    const { sinks, replacements } = makeSinks()
    const callbacks: Record<string, (e: unknown) => void> = {}
    const subscribed: string[] = []
    const inspector = {
      beforeRequestSent: async (cb: (e: unknown) => void) => {
        callbacks.request = cb
      },
      responseCompleted: async (cb: (e: unknown) => void) => {
        callbacks.response = cb
      },
      fetchError: async (cb: (e: unknown) => void) => {
        callbacks.failure = cb
      },
      bidi: {
        subscribe: async (events: string | string[]) => {
          subscribed.push(...(Array.isArray(events) ? events : [events]))
        },
        socket: { on: () => {} }
      }
    }
    await attachNetworkInspector({}, async () => inspector, sinks, silentLog)
    expect(subscribed).toEqual(['network.responseStarted'])
    callbacks.request(requestEventFor('R1'))
    // selenium-webdriver hands every network event to every hook's callback.
    callbacks.failure(requestEventFor('R1'))
    expect(replacements).toEqual([])
    callbacks.failure({
      request: { request: 'R1' },
      timestamp: 2,
      errorText: 'net::ERR_FAILED'
    })
    expect(replacements).toHaveLength(1)
    expect(replacements[0].entry).toMatchObject({
      status: 0,
      error: 'net::ERR_FAILED'
    })
  })

  it('keeps a row still open when the session outgrows the tracked set', () => {
    const { sinks, replacements } = makeSinks()
    const rows = new Map<string, NetworkRequest>()
    handleBidiRequestSent(requestEventFor('open'), rows, sinks, silentLog)
    for (let i = 0; i < 5000; i++) {
      const id = `done-${i}`
      handleBidiRequestSent(requestEventFor(id), rows, sinks, silentLog)
      handleBidiResponseCompleted(
        {
          request: { request: id },
          timestamp: 2,
          response: { status: 200, headers: [] }
        },
        rows,
        sinks,
        silentLog
      )
    }
    expect(rows.size).toBe(5000)
    expect(rows.has('open')).toBe(true)
    handleBidiFetchError(
      {
        request: { request: 'open' },
        timestamp: 3,
        errorText: 'net::ERR_ABORTED'
      },
      rows,
      sinks,
      silentLog
    )
    expect(replacements.at(-1)?.entry).toMatchObject({ id: 'open', status: 0 })
  })
})

describe('buildBidiSinks', () => {
  function makeTarget() {
    const sent: Array<[string, unknown]> = []
    const recorded: NetworkRequest[][] = []
    const target: BidiSinkTarget = {
      consoleLogs: [],
      recordNetworkRequests: (reqs) => recorded.push(reqs),
      bidiNetworkObserved: false,
      sendUpstream: (event, data) => sent.push([event, data])
    }
    return { target, sent, recorded }
  }
  const request = (id: string, url = 'https://x/'): NetworkRequest => ({
    id,
    url,
    method: 'GET',
    type: 'document',
    timestamp: 1,
    startTime: 0
  })

  it('keeps and forwards a console entry', () => {
    const { target, sent } = makeTarget()
    const entry = { type: 'log' as const, args: ['hi'], timestamp: 1 }
    buildBidiSinks(target).pushConsoleLog(entry)
    expect(target.consoleLogs).toEqual([entry])
    expect(sent).toEqual([['consoleLogs', [entry]]])
    expect(target.bidiNetworkObserved).toBe(false)
  })

  it('latches console evidence on a console entry, not on an uncaught exception', () => {
    // The page's collector patches console methods and never lists an uncaught exception.
    const { target } = makeTarget()
    const sinks = buildBidiSinks(target)
    handleBidiJsException({ text: 'Uncaught TypeError' }, sinks, () => {})
    expect(target.bidiConsoleSince).toBeUndefined()
    handleBidiConsoleEntry(
      { level: 'info', text: 'hi', timestamp: 100 },
      sinks,
      () => {}
    )
    handleBidiConsoleEntry(
      { level: 'info', text: 'again', timestamp: 200 },
      sinks,
      () => {}
    )
    expect(target.bidiConsoleSince).toBe(100)
    expect(target.consoleLogs).toHaveLength(3)
  })

  it('latches network evidence and records a pushed request through the capturer', () => {
    const { target, recorded } = makeTarget()
    buildBidiSinks(target).pushNetworkRequest(request('a'))
    expect(target.bidiNetworkObserved).toBe(true)
    expect(recorded).toEqual([[request('a')]])
  })

  it('records a replacement under the id it replaces', () => {
    const { target, recorded } = makeTarget()
    buildBidiSinks(target).replaceNetworkRequest(
      'a',
      request('a', 'https://done/')
    )
    expect(target.bidiNetworkObserved).toBe(true)
    expect(recorded).toEqual([[request('a', 'https://done/')]])
  })

  it('marks the rows of a hop a replayed rerun answered from the recording, and no other', () => {
    const { target, recorded } = makeTarget()
    target.replayedRequests = new ReplayedRequests()
    const sinks = buildBidiSinks(target)
    const rows = new Map<string, NetworkRequest>()
    const sent = (id: string, redirectCount = 0) =>
      handleBidiRequestSent(
        { redirectCount, request: { request: id, url: 'https://x/api' } },
        rows,
        sinks,
        silentLog
      )
    const completed = (id: string, redirectCount = 0) =>
      handleBidiResponseCompleted(
        { redirectCount, request: { request: id }, response: { status: 200 } },
        rows,
        sinks,
        silentLog
      )
    sent('served')
    target.replayedRequests.answering('served')
    sent('live')
    sent('hop', 1)
    target.replayedRequests.answering('hop#1')
    completed('served')
    completed('live')
    completed('hop', 1)
    const closed = recorded.flat().filter((row) => row.status === 200)
    expect(closed.map((row) => [row.id, row.replayed ?? false])).toEqual([
      ['served', true],
      ['live', false],
      ['hop#1', true]
    ])
  })
})

describe('attachNetworkInspector with page bodies', () => {
  it("lists a page load's row again with the HTML the browser kept, and a subresource's never", async () => {
    const { sinks, replacements } = makeSinks()
    const callbacks: Record<string, (e: unknown) => void> = {}
    const inspector = {
      beforeRequestSent: async (cb: (e: unknown) => void) => {
        callbacks.request = cb
      },
      responseCompleted: async (cb: (e: unknown) => void) => {
        callbacks.response = cb
      },
      fetchError: async () => {}
    }
    const getData = vi.fn(async () => ({
      type: 'string' as const,
      value: '<h1>Login</h1>'
    }))
    const pageBodies = new PageBodies()
    await pageBodies.start(
      { addDataCollector: async () => 'c1', getData },
      silentLog
    )
    await attachNetworkInspector(
      {},
      async () => inspector,
      sinks,
      silentLog,
      undefined,
      pageBodies
    )
    const sent = (id: string, url: string, navigation: string | null) => ({
      request: { request: id, url, method: 'GET' },
      navigation,
      timestamp: 1
    })
    const answered = (id: string, navigation: string | null) => ({
      request: { request: id },
      navigation,
      timestamp: 2,
      response: {
        status: 200,
        mimeType: 'text/html',
        headers: [{ name: 'Content-Type', value: 'text/html' }]
      }
    })
    callbacks.request(sent('R1', 'https://site.test/login', 'nav-1'))
    callbacks.request(sent('R2', 'https://site.test/app.css', null))
    callbacks.response(answered('R1', 'nav-1'))
    callbacks.response(answered('R2', null))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(getData).toHaveBeenCalledTimes(1)
    expect(
      replacements.map(({ id, entry }) => [id, entry.responseBody])
    ).toEqual([
      ['R1', undefined],
      ['R2', undefined],
      ['R1', '<h1>Login</h1>']
    ])
  })
})
