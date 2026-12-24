import { describe, it, expect, vi } from 'vitest'
import { SessionCapturer } from '../src/session.js'
import type { CommandLog, NightwatchBrowser } from '../src/types.js'

type CommandLogWithId = CommandLog & { _id: number }

function makeMockBrowser(
  overrides: Partial<Record<string, unknown>> = {}
): NightwatchBrowser {
  return {
    url: vi.fn(async () => ({})),
    execute: vi.fn(async () => ({ value: null })),
    executeAsync: vi.fn(async () => ({ value: null })),
    pause: vi.fn(async () => ({})),
    ...overrides
  } as unknown as NightwatchBrowser
}

function makeCapturer(browser?: NightwatchBrowser): SessionCapturer {
  // No hostname/port → no WebSocket; lets us unit-test the capture surface
  // without a backend stub.
  return new SessionCapturer({}, browser)
}

describe('SessionCapturer.captureCommand', () => {
  it("records a typing command's text parts joined", async () => {
    const cap = makeCapturer()
    await cap.captureCommand(
      'setValue',
      ['#password', ['Super', 'Secret']],
      undefined,
      undefined
    )
    expect(cap.commandsLog[0].args).toEqual(['#password', 'SuperSecret'])
  })

  // Regression: a `pause(800)` queued behind a slow `url` read as 3.3 s, counted from when the test queued it.
  it('starts a queued command when the one before it ended', async () => {
    const cap = new SessionCapturer({})
    const queued = (command: string, sequence: number, timestamp: number) =>
      cap.captureCommand(command, [], undefined, undefined, {
        startTime: 1000,
        timestamp,
        sequence
      })
    await queued('url', 1, 3500)
    await queued('pause', 2, 4300)
    expect(
      cap.commandsLog.map((row) => [row.startTime, row.timestamp])
    ).toEqual([
      [1000, 3500],
      [3500, 4300]
    ])
  })

  // Regression: a `waitUntil` that reads two elements lost its earlier rounds each time the first was read again.
  it("keeps a folded row's first start, whatever ran between its attempts", async () => {
    const cap = new SessionCapturer({})
    const read = (sequence: number, startTime: number, timestamp: number) => ({
      sequence,
      startTime,
      timestamp
    })
    await cap.captureCommand(
      'getText',
      ['#a'],
      '',
      undefined,
      read(1, 1000, 1100)
    )
    await cap.captureCommand(
      'getText',
      ['#b'],
      '',
      undefined,
      read(2, 1100, 1900)
    )
    const { entry } = cap.replaceCommand(
      (cap.commandsLog[0] as CommandLogWithId)._id,
      'getText',
      ['#a'],
      'done',
      undefined,
      read(3, 1950, 2000)
    )
    expect([entry.startTime, entry.timestamp]).toEqual([1000, 2000])
  })

  it('pushes the entry into commandsLog with a stable _id', async () => {
    const cap = makeCapturer()
    await cap.captureCommand('click', ['#btn'], { ok: true }, undefined)
    await cap.captureCommand('url', ['https://x'], undefined, undefined)
    expect(cap.commandsLog).toHaveLength(2)
    expect(cap.commandsLog[0]).toMatchObject({
      command: 'click',
      args: ['#btn'],
      result: { ok: true }
    })
    expect((cap.commandsLog[0] as CommandLogWithId)._id).not.toBe(
      (cap.commandsLog[1] as CommandLogWithId)._id
    )
  })

  it('carries the row metadata off the meta bag', async () => {
    const cap = makeCapturer()
    await cap.captureCommand('getText', ['#flash'], undefined, undefined, {
      timestamp: 12345,
      startTime: 12300,
      sequence: 7,
      callSource: '/tests/spec.js:5',
      selector: '#flash'
    })
    expect(cap.commandsLog[0]).toMatchObject({
      timestamp: 12345,
      startTime: 12300,
      sequence: 7,
      callSource: '/tests/spec.js:5',
      selector: '#flash'
    })
  })

  it('serializes Error before storing', async () => {
    const cap = makeCapturer()
    const err = new Error('boom')
    await cap.captureCommand('click', [], undefined, err)
    const stored = cap.commandsLog[0].error as { name: string; message: string }
    expect(stored.name).toBe('Error')
    expect(stored.message).toBe('boom')
  })

  // The read fires from a timer while a later command is running; queued through
  // `browser.execute` it became that command's child and resolved its await early,
  // so a test's next `click` ran while a `setValue` was still typing.
  it('reads performance data after a navigation outside the command queue', async () => {
    const http = await import('node:http')
    const bodies: string[] = []
    const server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => {
        raw += c
      })
      req.on('end', () => {
        bodies.push(raw)
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify({
            value: { navigation: { url: 'https://x', timing: {} } }
          })
        )
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    const browser = makeMockBrowser({
      sessionId: 'sess-perf',
      transport: { settings: { webdriver: { host: '127.0.0.1', port } } }
    })
    const cap = makeCapturer(browser)
    const send = vi.spyOn(cap, 'sendUpstream')
    try {
      await cap.captureCommand('url', ['https://x'], undefined, undefined)
      await vi.waitFor(() => expect(bodies).toHaveLength(1), { timeout: 2000 })
      expect(bodies[0]).toContain('getEntriesByType')
      expect(browser.execute).not.toHaveBeenCalled()
      // The timings reach the dashboard by replacing the row already sent.
      await vi.waitFor(() =>
        expect(send).toHaveBeenCalledWith(
          'replaceCommand',
          expect.objectContaining({
            command: expect.objectContaining({ performance: expect.anything() })
          })
        )
      )
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('keeps a retried row on its first attempt start, so the retrying stays on it', async () => {
    const cap = makeCapturer(makeMockBrowser({ sessionId: 'sess-retry' }))
    try {
      await cap.captureCommand('getText', ['#flash'], 'first', undefined, {
        startTime: 1_000,
        timestamp: 1_100
      })
      const firstId = (cap.commandsLog[0] as { _id?: number })._id ?? -1
      const { entry } = cap.replaceCommand(
        firstId,
        'getText',
        ['#flash'],
        'last',
        undefined,
        { startTime: 9_000, timestamp: 9_100 }
      )
      expect(entry.startTime).toBe(1_000)
      expect(entry.timestamp).toBe(9_100)
      expect(entry.result).toBe('last')
    } finally {
      cap.cleanup()
    }
  })

  it('sends no timings for a navigation row a retry has replaced', async () => {
    const http = await import('node:http')
    let reads = 0
    const server = http.createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        reads++
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify({
            value: { navigation: { url: 'https://x', timing: {} } }
          })
        )
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    const browser = makeMockBrowser({
      sessionId: 'sess-perf',
      transport: { settings: { webdriver: { host: '127.0.0.1', port } } }
    })
    const cap = makeCapturer(browser)
    const send = vi.spyOn(cap, 'sendUpstream')
    try {
      await cap.captureCommand('url', ['https://x'], undefined, undefined)
      const firstId = (cap.commandsLog[0] as { _id?: number })._id ?? -1
      cap.replaceCommand(firstId, 'url', ['https://x'], undefined, undefined)
      await vi.waitFor(() => expect(reads).toBe(1), { timeout: 2000 })
      await new Promise((r) => setTimeout(r, 50))
      expect(send).not.toHaveBeenCalledWith('replaceCommand', expect.anything())
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('skips performance capture when error present', async () => {
    const execute = vi.fn()
    const browser = makeMockBrowser({ execute })
    const cap = makeCapturer(browser)
    await cap.captureCommand('url', ['https://x'], undefined, new Error('nav'))
    await new Promise((r) => setTimeout(r, 50))
    expect(execute).not.toHaveBeenCalled()
  })

  it('stores testUid on the captured entry', async () => {
    const cap = makeCapturer()
    await cap.captureCommand('click', ['.btn'], undefined, undefined, {
      testUid: 'uid-nightwatch-1'
    })
    expect(cap.commandsLog[0].testUid).toBe('uid-nightwatch-1')
  })

  it('leaves testUid undefined when not provided', async () => {
    const cap = makeCapturer()
    await cap.captureCommand('click', ['.btn'], undefined, undefined)
    expect(cap.commandsLog[0].testUid).toBeUndefined()
  })
})

describe('SessionCapturer.replaceCommand', () => {
  it('splices the old entry and reissues with a new _id', async () => {
    const cap = makeCapturer()
    await cap.captureCommand('click', ['#a'], undefined, undefined)
    const oldId = (cap.commandsLog[0] as CommandLogWithId)._id
    const oldTs = cap.commandsLog[0].timestamp
    const { entry, oldTimestamp } = cap.replaceCommand(
      oldId,
      'click',
      ['#a'],
      { ok: true },
      undefined
    )
    expect(oldTimestamp).toBe(oldTs)
    expect(cap.commandsLog).toHaveLength(1)
    expect((cap.commandsLog[0] as CommandLogWithId)._id).not.toBe(oldId)
    expect(entry.result).toEqual({ ok: true })
  })

  it("keeps the first attempt's order mark on a folded row, as it keeps its start, and a later one's when the first read none", async () => {
    const cap = makeCapturer()
    await cap.captureCommand('getText', ['#a'], 'x', undefined, {
      pageSeq: { doc: 1, seq: 2 }
    })
    expect(cap.commandsLog[0].pageSeq).toEqual({ doc: 1, seq: 2 })
    const firstId = (cap.commandsLog[0] as CommandLogWithId)._id
    const { entry: unmarked } = cap.replaceCommand(
      firstId,
      'getText',
      ['#a'],
      'y',
      undefined
    )
    expect(unmarked.pageSeq).toEqual({ doc: 1, seq: 2 })
    const { entry: marked } = cap.replaceCommand(
      unmarked._id!,
      'getText',
      ['#a'],
      'z',
      undefined,
      { pageSeq: { doc: 1, seq: 5 } }
    )
    // What the page saw after the first attempt came in while the row polled.
    expect(marked.pageSeq).toEqual({ doc: 1, seq: 2 })

    await cap.captureCommand('isEnabled', ['#b'], false, undefined)
    const unmarkedId = (cap.commandsLog.at(-1) as CommandLogWithId)._id
    const { entry: laterMark } = cap.replaceCommand(
      unmarkedId,
      'isEnabled',
      ['#b'],
      true,
      undefined,
      { pageSeq: { doc: 1, seq: 7 } }
    )
    expect(laterMark.pageSeq).toEqual({ doc: 1, seq: 7 })
  })

  it('adds no order mark to a row without one', async () => {
    const cap = makeCapturer()
    await cap.captureCommand('click', ['#a'], undefined, undefined)
    expect(cap.commandsLog[0]).not.toHaveProperty('pageSeq')
  })

  it('returns oldTimestamp=0 when oldId not found', async () => {
    const cap = makeCapturer()
    const { oldTimestamp } = cap.replaceCommand(
      999,
      'click',
      [],
      undefined,
      undefined
    )
    expect(oldTimestamp).toBe(0)
  })
})

/** A driver answering the performance log with `logs()` per read, recording
 *  each request it serves; everything else answers `null`. */
async function perfLogDriver(logs: () => unknown = () => []) {
  const http = await import('node:http')
  const requests: { url: string; body: string }[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => {
      raw += c
    })
    req.on('end', () => {
      requests.push({ url: req.url ?? '', body: raw })
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          value: req.url?.endsWith('/se/log') ? logs() : null
        })
      )
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as { port: number }).port
  const getLog = vi.fn(async () => logs())
  const browser = makeMockBrowser({
    getLog,
    sessionId: 'sess-perf',
    transport: { settings: { webdriver: { host: '127.0.0.1', port } } }
  })
  return {
    browser,
    getLog,
    requests,
    close: () => new Promise<void>((r) => server.close(() => r()))
  }
}

describe('SessionCapturer.captureNetworkFromPerformanceLogs', () => {
  it('short-circuits when BiDi is active (no double-emit)', async () => {
    const { browser, requests, close } = await perfLogDriver()
    const cap = makeCapturer(browser)
    cap.bidiActive = true
    cap.perfLogsRequested = true
    try {
      await cap.captureNetworkFromPerformanceLogs(browser)
      expect(requests).toHaveLength(0)
    } finally {
      await close()
    }
  })

  // The read is issued from the fire-and-forget drain and the navigation poll,
  // while the test's next command runs; a queued `browser.getLog` there becomes
  // that command's child and resolves its await early.
  it('reads the log over the WebDriver transport, never the command queue', async () => {
    const perfMessage = {
      message: JSON.stringify({
        message: {
          method: 'Network.requestWillBeSent',
          params: {
            requestId: 'r1',
            request: { url: 'https://x/api', method: 'GET', headers: {} },
            timestamp: 1
          }
        }
      }),
      timestamp: 1700000000000
    }
    const finishMessage = {
      message: JSON.stringify({
        message: {
          method: 'Network.responseReceived',
          params: {
            requestId: 'r1',
            response: {
              status: 200,
              statusText: 'OK',
              headers: { 'content-type': 'application/json' },
              mimeType: 'application/json'
            }
          }
        }
      }),
      timestamp: 1700000000100
    }
    const loadingFinished = {
      message: JSON.stringify({
        message: {
          method: 'Network.loadingFinished',
          params: { requestId: 'r1', encodedDataLength: 42 }
        }
      }),
      timestamp: 1700000000200
    }
    const { browser, getLog, requests, close } = await perfLogDriver(() => [
      perfMessage,
      finishMessage,
      loadingFinished
    ])
    const cap = makeCapturer(browser)
    cap.perfLogsRequested = true
    try {
      await cap.captureNetworkFromPerformanceLogs(browser)
      expect(getLog).not.toHaveBeenCalled()
      expect(requests).toEqual([
        {
          url: '/session/sess-perf/se/log',
          body: JSON.stringify({ type: 'performance' })
        }
      ])
      expect(cap.networkRequests).toHaveLength(1)
      expect(cap.networkRequests[0]).toMatchObject({
        url: 'https://x/api',
        method: 'GET',
        status: 200
      })
    } finally {
      await close()
    }
  })

  // A slow API the test timed out on: the read at test end sees it start and
  // not finish, and the log returns each event once.
  it('lists a request still waiting at the end of a read, and completes it in place on a later one', async () => {
    const event = (method: string, params: object, timestamp: number) => ({
      level: 'INFO',
      message: JSON.stringify({ message: { method, params } }),
      timestamp
    })
    const reads = [
      [
        event(
          'Network.requestWillBeSent',
          {
            requestId: 'slow',
            request: { url: 'https://x/api/orders', method: 'GET' },
            timestamp: 1
          },
          1700000000000
        )
      ],
      [
        event(
          'Network.responseReceived',
          {
            requestId: 'slow',
            response: { status: 200, statusText: 'OK', headers: {} },
            timestamp: 26
          },
          1700000025000
        ),
        event(
          'Network.loadingFinished',
          { requestId: 'slow', encodedDataLength: 42, timestamp: 26 },
          1700000025000
        )
      ]
    ]
    const { browser, close } = await perfLogDriver(() => reads.shift() ?? [])
    const cap = makeCapturer(browser)
    cap.perfLogsRequested = true
    try {
      await cap.captureNetworkFromPerformanceLogs(browser)
      expect(cap.networkRequests).toHaveLength(1)
      const open = cap.networkRequests[0]
      expect(open).toMatchObject({ url: 'https://x/api/orders', method: 'GET' })
      expect(open.status).toBeUndefined()

      await cap.captureNetworkFromPerformanceLogs(browser)
      expect(cap.networkRequests).toHaveLength(1)
      expect(cap.networkRequests[0]).toMatchObject({
        id: open.id,
        url: 'https://x/api/orders',
        status: 200,
        time: 25_000
      })
    } finally {
      await close()
    }
  })

  it('records nothing when the driver refuses the log type', async () => {
    const { browser, close } = await perfLogDriver(() => ({
      error: 'invalid argument',
      message: "log type 'performance' not found",
      stacktrace: ''
    }))
    const cap = makeCapturer(browser)
    cap.perfLogsRequested = true
    try {
      await expect(
        cap.captureNetworkFromPerformanceLogs(browser)
      ).resolves.toBeUndefined()
      expect(cap.networkRequests).toHaveLength(0)
    } finally {
      await close()
    }
  })

  // A perf log exists only because the session asked for one, so without the
  // capability the fetch can only fail, once per command.
  it('does not fetch when the session asked for no perf log', async () => {
    const { browser, requests, close } = await perfLogDriver()
    const cap = makeCapturer(browser)
    try {
      await cap.captureNetworkFromPerformanceLogs(browser)
      expect(requests).toHaveLength(0)
    } finally {
      await close()
    }
  })
})

describe('SessionCapturer.takeScreenshotViaHttp', () => {
  it('returns null when no sessionId on the browser', async () => {
    const browser = makeMockBrowser()
    const cap = makeCapturer(browser)
    expect(await cap.takeScreenshotViaHttp(browser)).toBeNull()
  })

  it('parses { value } JSON from the driver screenshot endpoint', async () => {
    const http = await import('node:http')
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ value: 'base64data' }))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    const browser = makeMockBrowser({
      sessionId: 'sess-1',
      transport: {
        settings: { webdriver: { host: '127.0.0.1', port } }
      }
    })
    const cap = makeCapturer(browser)
    try {
      expect(await cap.takeScreenshotViaHttp(browser)).toBe('base64data')
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('returns null when the response body is not JSON', async () => {
    const http = await import('node:http')
    const server = http.createServer((_req, res) => {
      res.end('<<not json>>')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    const browser = makeMockBrowser({
      sessionId: 'sess-2',
      transport: {
        settings: { webdriver: { host: '127.0.0.1', port } }
      }
    })
    const cap = makeCapturer(browser)
    try {
      expect(await cap.takeScreenshotViaHttp(browser)).toBeNull()
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('returns null when the request fails (no listener)', async () => {
    // Connect to a port nothing is listening on
    const browser = makeMockBrowser({
      sessionId: 'sess-3',
      transport: {
        settings: { webdriver: { host: '127.0.0.1', port: 1 } }
      }
    })
    const cap = makeCapturer(browser)
    expect(await cap.takeScreenshotViaHttp(browser)).toBeNull()
  })
})

describe('SessionCapturer.captureTrace', () => {
  it('delegates to captureNetworkFromPerformanceLogs and stops when no collector', async () => {
    const browser = makeMockBrowser({
      // execute is called: first to check window.wdioTraceCollector, returns false-equivalent
      execute: vi.fn(async () => ({ value: false }))
    })
    const cap = makeCapturer(browser)
    await cap.captureTrace(browser)
    // No mutations / commands added since collector not present
    expect(cap.networkRequests).toHaveLength(0)
  })

  it('processes trace payload when collector is present', async () => {
    // The drain goes over the raw WebDriver HTTP transport, never through
    // `browser.execute` — that is a QUEUED command, and deferring the drain off
    // Nightwatch's callback stack to use it lost the outgoing page's field edits
    // whenever the next command navigated.
    const http = await import('node:http')
    const bodies: string[] = []
    const server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => {
        raw += c
      })
      req.on('end', () => {
        bodies.push(raw)
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify({
            value: {
              mutations: [
                { type: 'attributes', addedNodes: [], removedNodes: [] }
              ],
              networkRequests: [],
              consoleLogs: []
            }
          })
        )
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    const browser = makeMockBrowser({
      sessionId: 'sess-drain',
      transport: { settings: { webdriver: { host: '127.0.0.1', port } } }
    })
    const cap = makeCapturer(browser)
    try {
      await cap.captureTrace(browser)
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).toContain('getTraceData')
      expect(cap.mutations).toHaveLength(1)
      expect(browser.execute).not.toHaveBeenCalled()
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('asks the page for its stylesheets and fonts when the run stores them', async () => {
    const http = await import('node:http')
    const bodies: string[] = []
    const server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => {
        raw += c
      })
      req.on('end', () => {
        bodies.push(raw)
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify({ value: { mutations: [], pendingResources: 0 } })
        )
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    const browser = makeMockBrowser({
      sessionId: 'sess-resources',
      transport: { settings: { webdriver: { host: '127.0.0.1', port } } }
    })
    const cap = makeCapturer(browser)
    cap.pageResourceStore.mode = 'styles'
    try {
      await cap.captureTraceAtTestEnd(browser)
      expect(bodies[0]).toContain(
        'getTraceData({\\"resources\\":\\"styles\\",\\"stored\\":[]})'
      )
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  // The collector's buffer dies with the document, so on a navigating command
  // the drain has to reach the driver first; performance logs only accumulate,
  // so they lose nothing by waiting.
  it('drains the collector before it reads the performance logs', async () => {
    const http = await import('node:http')
    const order: string[] = []
    const server = http.createServer((req, res) => {
      order.push(req.url?.endsWith('/se/log') ? 'perf-logs' : 'drain')
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({ value: req.url?.endsWith('/se/log') ? [] : null })
      )
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    const browser = makeMockBrowser({
      sessionId: 'sess-order',
      transport: { settings: { webdriver: { host: '127.0.0.1', port } } }
    })
    const cap = makeCapturer(browser)
    cap.perfLogsRequested = true
    try {
      await cap.captureTrace(browser)
      // A `null` payload also sends the drain through its recovery probes, so
      // assert on the boundary: every driver request comes first, and the
      // performance logs run last — and still run at all, which the early
      // return inside the drain would otherwise skip.
      expect(order[0]).toBe('drain')
      expect(order[order.length - 1]).toBe('perf-logs')
      expect(order.filter((step) => step === 'perf-logs')).toHaveLength(1)
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})

/** One request as Chrome's performance log reports it, with its wall clock. */
const perfLog = (url: string, wallTime: number) =>
  [
    [
      'Network.requestWillBeSent',
      {
        requestId: 'R1',
        request: { url, method: 'GET', headers: { accept: '*/*' } },
        timestamp: 2.0,
        wallTime
      }
    ],
    [
      'Network.responseReceived',
      {
        requestId: 'R1',
        response: {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'text/javascript' },
          mimeType: 'text/javascript'
        },
        timestamp: 2.1
      }
    ],
    ['Network.loadingFinished', { requestId: 'R1', timestamp: 2.15 }]
  ].map(([method, params]) => ({
    level: 'INFO',
    timestamp: 1000,
    message: JSON.stringify({ message: { method, params } })
  }))

/**
 * BiDi counts as the network source only once it has delivered an event:
 * against Appium 3.7's XCUITest driver the inspectors attach and then send
 * nothing, and gating on the attach alone withheld the page's only rows.
 */
describe('SessionCapturer.captureTrace and BiDi evidence', () => {
  const resourceTimingRow = {
    id: 'rt-1',
    url: 'https://x/app.js',
    method: 'GET',
    type: 'script',
    timestamp: 2,
    startTime: 1,
    source: 'resource-timing'
  }

  /** A driver whose drains answer `batches` in turn, the last one repeated;
   *  `null` is a document with no collector, and the url read that recovery
   *  then makes finds no document either. */
  async function drainingServer(
    batches: (unknown[] | null)[] = [[resourceTimingRow]],
    logs: () => unknown = () => []
  ) {
    const http = await import('node:http')
    let drains = 0
    const server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => {
        raw += c
      })
      req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        if (req.url?.endsWith('/se/log')) {
          res.end(JSON.stringify({ value: logs() }))
          return
        }
        const batch = raw.includes('location.href')
          ? null
          : batches[Math.min(drains++, batches.length - 1)]
        res.end(
          JSON.stringify({
            value: batch && { mutations: [], networkRequests: batch }
          })
        )
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    const browser = makeMockBrowser({
      sessionId: 'sess-bidi',
      transport: { settings: { webdriver: { host: '127.0.0.1', port } } }
    })
    return {
      browser,
      close: () => new Promise<void>((r) => server.close(() => r()))
    }
  }

  it('keeps the page’s rows while an attached BiDi has delivered nothing', async () => {
    const { browser, close } = await drainingServer()
    const cap = makeCapturer(browser)
    cap.bidiActive = true
    try {
      await cap.captureTrace(browser)
      expect(cap.networkRequests.map((r) => r.id)).toEqual(['rt-1'])
    } finally {
      await close()
    }
  })

  /** The page's row for the load the log lists, and a second request to the
   *  same url inside the window. */
  const pageRow = { ...resourceTimingRow, timestamp: 1_760_000_000_500 }
  const laterSameUrl = {
    ...resourceTimingRow,
    id: 'rt-2',
    timestamp: 1_760_000_001_000
  }
  /** A log that lists the load once, at its first read. */
  const logListingOnce = () => {
    let read = 0
    return () =>
      read++ === 0 ? perfLog('https://x/app.js', 1760000000.52) : []
  }

  it('drops the page’s row for a load the log listed first, and only that row', async () => {
    // The log is read after the drain, so a load completing between the two
    // reaches the session as the log's row first and the page's a drain
    // later. A second request to the same url inside the window is a request
    // of its own: it keeps its row rather than being read as the first's
    // second listing, which a scan of every row the session held did.
    const { browser, close } = await drainingServer(
      [[], [pageRow], [laterSameUrl]],
      logListingOnce()
    )
    const cap = makeCapturer(browser)
    cap.perfLogsRequested = true
    try {
      await cap.captureTrace(browser)
      expect(cap.networkRequests.map((r) => r.id)).toEqual(['1000-R1'])
      await cap.captureTrace(browser)
      expect(cap.networkRequests.map((r) => r.id)).toEqual(['1000-R1'])
      await cap.captureTrace(browser)
      expect(cap.networkRequests.map((r) => r.id)).toEqual(['1000-R1', 'rt-2'])
    } finally {
      await close()
    }
  })

  it('spends what the log listed on a drain that found no collector', async () => {
    // The drain reached the driver and the document the load belonged to is
    // gone, so its row is never coming; kept, the load would take the next
    // document's row for the same url.
    const { browser, close } = await drainingServer(
      [[], null, [laterSameUrl]],
      logListingOnce()
    )
    const cap = makeCapturer(browser)
    cap.perfLogsRequested = true
    try {
      await cap.captureTrace(browser)
      await cap.captureTrace(browser)
      await cap.captureTrace(browser)
      expect(cap.networkRequests.map((r) => r.id)).toEqual(['1000-R1', 'rt-2'])
    } finally {
      await close()
    }
  })

  it('drops them once the BiDi sink has received a request', async () => {
    const { buildBidiSinks } = await import('../src/bidi.js')
    const { browser, close } = await drainingServer()
    const cap = makeCapturer(browser)
    cap.bidiActive = true
    buildBidiSinks(cap).pushNetworkRequest({
      id: 'bidi-1',
      url: 'https://x/',
      method: 'GET',
      type: 'document',
      timestamp: 1,
      startTime: 0
    })
    try {
      await cap.captureTrace(browser)
      expect(cap.networkRequests.map((r) => r.id)).toEqual(['bidi-1'])
    } finally {
      await close()
    }
  })
})

describe('SessionCapturer.captureNetworkFromPerformanceLogs upgrades', () => {
  it('upgrades the page’s Resource Timing row in place with what the log saw', async () => {
    // The drain runs before the log is read, so the page's row for a load is
    // already in the session; the log's headers and status replace it under
    // the same id rather than listing the load twice.
    const { browser, close } = await perfLogDriver(() =>
      perfLog('https://x/app.js', 1760000000.52)
    )
    const cap = makeCapturer(browser)
    cap.perfLogsRequested = true
    cap.networkRequests.push({
      id: 'rt-1',
      url: 'https://x/app.js',
      method: 'GET',
      type: 'script',
      timestamp: 1_760_000_000_500,
      startTime: 500,
      source: 'resource-timing'
    })
    const upstream = vi.spyOn(cap, 'sendUpstream')

    await cap.captureNetworkFromPerformanceLogs(browser).finally(close)

    expect(cap.networkRequests).toHaveLength(1)
    expect(cap.networkRequests[0]).toMatchObject({
      id: 'rt-1',
      status: 200,
      responseHeaders: { 'content-type': 'text/javascript' }
    })
    expect(cap.networkRequests[0].source).toBeUndefined()
    expect(upstream).toHaveBeenCalledWith('networkRequests', [
      expect.objectContaining({ id: 'rt-1', status: 200 })
    ])
  })

  it('still appends a load the page never reported', async () => {
    const { browser, close } = await perfLogDriver(() =>
      perfLog('https://x/other.js', 1760000000.52)
    )
    const cap = makeCapturer(browser)
    cap.perfLogsRequested = true

    await cap.captureNetworkFromPerformanceLogs(browser).finally(close)

    expect(cap.networkRequests.map((r) => r.url)).toEqual([
      'https://x/other.js'
    ])
  })
})

describe('SessionCapturer.anchorAfterNavigation', () => {
  /** A driver whose `performance.timeOrigin` reads follow `origins`, and whose
   *  drain answers an anchored payload. Every request is one JSON response, so
   *  the sequence of reads is what drives the poll. */
  async function driverServing(origins: number[]) {
    const http = await import('node:http')
    const seen: string[] = []
    let read = 0
    const server = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => {
        raw += c
      })
      req.on('end', () => {
        const isOriginRead = raw.includes('timeOrigin')
        seen.push(isOriginRead ? 'origin' : 'drain')
        res.setHeader('content-type', 'application/json')
        res.end(
          JSON.stringify({
            value: isOriginRead
              ? (origins[Math.min(read++, origins.length - 1)] ?? null)
              : { mutations: [], networkRequests: [], consoleLogs: [] }
          })
        )
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    const browser = makeMockBrowser({
      sessionId: 'sess-anchor',
      transport: { settings: { webdriver: { host: '127.0.0.1', port } } }
    })
    return {
      browser,
      seen,
      close: () => new Promise<void>((r) => server.close(() => r()))
    }
  }

  // The destination used to be anchored only by a drain slow enough to land
  // after the navigation. `performance.timeOrigin` is the document's own birth
  // time, so a change in it IS the replacement, whatever the latency.
  it('drains once the document origin changes', async () => {
    const { browser, seen, close } = await driverServing([1000, 1000, 2000])
    const cap = makeCapturer(browser)
    cap.preloadRegistered = true
    try {
      await cap.anchorAfterNavigation(browser)
      expect(seen).toContain('drain')
    } finally {
      await close()
    }
  })

  // A command that navigated nowhere must not force an anchor of the page it
  // is already on. The first call establishes the baseline, so this asserts on
  // the second.
  it('does not drain when the document is never replaced', async () => {
    const { browser, seen, close } = await driverServing([1000])
    const cap = makeCapturer(browser)
    cap.preloadRegistered = true
    try {
      await cap.anchorAfterNavigation(browser)
      seen.length = 0
      await cap.anchorAfterNavigation(browser)
      expect(seen).not.toContain('drain')
    } finally {
      await close()
    }
  })

  // `browser.url` waits for load, so the run's first DOM-mutating command
  // normally completes with the destination already current. Baselining against
  // the document we are standing on would compare it with itself and drop the
  // anchor, leaving the trace on the page before it.
  // A wait is sent running the moment it is invoked, so it is newest while the
  // click before it navigates; it has not ended, so it did not cause the navigation.
  it('credits the navigation to the newest row that has ended, not a wait still running', async () => {
    const { browser, close } = await driverServing([1000, 2000])
    const cap = makeCapturer(browser)
    cap.preloadRegistered = true
    const drain = vi.spyOn(cap, 'captureTrace').mockResolvedValue()
    try {
      await cap.captureCommand('click', ['#submit'], null, undefined, {
        timestamp: 100
      })
      const wait = cap.openCommand('waitForElementPresent', ['#flash'], {
        startTime: 200
      })
      await cap.anchorAfterNavigation(browser)
      expect(drain.mock.lastCall?.[2]).toBe(100)
      cap.closeCommand(wait, true, undefined, 300)
      await cap.anchorAfterNavigation(browser)
      expect(drain.mock.lastCall?.[2]).toBe(300)
    } finally {
      await close()
    }
  })

  it('credits the navigation to a wait that ended after the reads it issued', async () => {
    const { browser, close } = await driverServing([1000, 2000])
    const cap = makeCapturer(browser)
    cap.preloadRegistered = true
    const drain = vi.spyOn(cap, 'captureTrace').mockResolvedValue()
    try {
      const wait = cap.openCommand('waitUntil', [], { startTime: 200 })
      await cap.captureCommand('getText', ['#flash'], 'x', undefined, {
        timestamp: 250,
        parentId: wait.id
      })
      cap.closeCommand(wait, true, undefined, 300)
      expect(cap.commandsLog.at(-1)).toBe(wait)
      await cap.anchorAfterNavigation(browser)
      expect(drain.mock.lastCall?.[2]).toBe(300)
    } finally {
      await close()
    }
  })

  it('anchors the first command even when its navigation already committed', async () => {
    const { browser, seen, close } = await driverServing([2000])
    const cap = makeCapturer(browser)
    cap.preloadRegistered = true
    try {
      await cap.anchorAfterNavigation(browser)
      expect(seen).toContain('drain')
    } finally {
      await close()
    }
  })
})
