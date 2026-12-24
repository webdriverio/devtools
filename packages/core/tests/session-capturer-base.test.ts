import {
  NETWORK_CAPTURE_SOURCE,
  replaceCommand,
  type CommandLog,
  type NetworkRequest,
  type ReplaceCommandWsPayload
} from '@wdio/devtools-shared'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { replayBlockedRequests } from '../src/network-replay.js'
import { SessionCapturerBase } from '../src/session-capturer.js'

/**
 * Test subclass that exposes the protected `processTracePayload` and
 * captures `sendUpstream` calls in-memory. Constructed with no WS opts so
 * the base skips the network connection entirely — keeps tests offline.
 */
class TestSessionCapturer extends SessionCapturerBase {
  upstream: Array<{ scope: string; data: unknown }> = []

  constructor() {
    super({})
  }

  override sendUpstream(event: string, data: unknown): void {
    this.upstream.push({ scope: event, data })
  }

  process(
    payload: {
      mutations?: unknown
      traceLogs?: unknown
      consoleLogs?: unknown
      networkRequests?: unknown
      metadata?: unknown
      pageResources?: unknown
      resourceReReads?: unknown
      pendingResources?: unknown
      orderEvents?: unknown
      replayBlocked?: unknown
    },
    opts?: {
      skipConsoleLogs?: boolean
      driverServesNetwork?: boolean
    }
  ) {
    return this.processTracePayload(payload, opts)
  }
}

/** The two network rows a drain carries: the patched fetch, which holds the
 *  body nothing else captures, and a Resource Timing row for a script load. */
const patchedFetch = {
  id: 'r1',
  url: 'https://x/api',
  method: 'POST',
  timestamp: 1,
  startTime: 0,
  type: 'fetch',
  responseBody: '{"ok":true}'
}
const resourceTimingRow = {
  id: 'rt-1-0',
  url: 'https://x/app.js',
  method: 'GET',
  timestamp: 2,
  startTime: 1,
  type: 'script',
  source: NETWORK_CAPTURE_SOURCE.RESOURCE_TIMING
}

let cap: TestSessionCapturer
beforeEach(() => {
  cap = new TestSessionCapturer()
})

describe('processTracePayload — metadata merge', () => {
  it('merges metadata across calls (later writes win on overlap; prior keys preserved)', () => {
    cap.process({ metadata: { url: 'first', sessionId: 'a' } })
    cap.process({ metadata: { url: 'second' } })
    expect(cap.metadata?.url).toBe('second')
    expect(cap.metadata?.sessionId).toBe('a')
    // Each metadata call produces one broadcast
    expect(cap.upstream.filter((u) => u.scope === 'metadata')).toHaveLength(2)
  })
})

/**
 * The exporter serializes the capturer's own `metadata`, and before this method
 * the only writer of it was `processTracePayload` — i.e. the page-side
 * collector. A native session has no collector, so a value resolved on the
 * driver reached a live dashboard through `sendUpstream` and was then dropped
 * before the zip: that is why a native capture claimed a viewport it had never
 * measured.
 */
describe('mergeMetadata — the driver-side writer', () => {
  it('stores as well as publishes', () => {
    cap.mergeMetadata({ sessionId: 'a', url: 'first' })

    expect(cap.metadata?.sessionId).toBe('a')
    expect(cap.upstream).toEqual([
      { scope: 'metadata', data: { sessionId: 'a', url: 'first' } }
    ])
  })

  it('merges rather than replaces, so a partial cannot wipe a prior field', () => {
    cap.mergeMetadata({ device: { platform: 'ios', name: 'iPhone 17' } })
    cap.mergeMetadata({ url: 'https://example.com' })

    expect(cap.metadata?.device).toEqual({
      platform: 'ios',
      name: 'iPhone 17'
    })
    expect(cap.metadata?.url).toBe('https://example.com')
  })

  it('publishes the merged bag, not the fragment it was handed', () => {
    // The dashboard merges per session too, but sending the whole bag keeps a
    // late-joining client from seeing only the last fragment.
    cap.mergeMetadata({ sessionId: 'a' })
    cap.mergeMetadata({ url: 'later' })

    expect(cap.upstream.at(-1)?.data).toEqual({
      sessionId: 'a',
      url: 'later'
    })
  })

  it('is the path processTracePayload takes, so both writers agree', () => {
    cap.mergeMetadata({ sessionId: 'a' })
    cap.process({ metadata: { url: 'from-the-page' } })

    expect(cap.metadata).toEqual({ sessionId: 'a', url: 'from-the-page' })
  })
})

describe('processTracePayload — BiDi gating (the duplicate-suppression contract)', () => {
  it('skips consoleLogs entirely when skipConsoleLogs is set', () => {
    cap.process(
      { consoleLogs: [{ type: 'info', args: ['x'], timestamp: 1 }] },
      { skipConsoleLogs: true }
    )
    expect(cap.consoleLogs).toEqual([])
    expect(cap.upstream.find((u) => u.scope === 'consoleLogs')).toBeUndefined()
  })

  it('still pushes consoleLogs/networkRequests when no gate is set, tagging logs source="browser"', () => {
    cap.process({
      consoleLogs: [{ type: 'info', args: ['x'], timestamp: 1, source: 'test' }]
    })
    expect(cap.consoleLogs[0].source).toBe('browser') // overridden
    expect(cap.upstream.find((u) => u.scope === 'consoleLogs')).toBeDefined()
  })

  it('drops the Resource Timing rows and holds an unpaired fetch while a driver serves', () => {
    // The driver reports the script load with its headers; the patched fetch waits for its driver row.
    cap.process(
      { networkRequests: [patchedFetch, resourceTimingRow] },
      { driverServesNetwork: true }
    )
    expect(cap.networkRequests).toEqual([])
    expect(
      cap.upstream.find((u) => u.scope === 'networkRequests')
    ).toBeUndefined()
  })

  it('sends nothing when the gate leaves no row', () => {
    cap.process(
      { networkRequests: [resourceTimingRow] },
      { driverServesNetwork: true }
    )
    expect(cap.networkRequests).toEqual([])
    expect(
      cap.upstream.find((u) => u.scope === 'networkRequests')
    ).toBeUndefined()
  })

  it('keeps the Resource Timing rows when nothing else serves the session', () => {
    // Safari and Appium: the page is the only network source there is.
    cap.process({ networkRequests: [patchedFetch, resourceTimingRow] })
    expect(cap.networkRequests).toEqual([patchedFetch, resourceTimingRow])
  })
})

describe('processTracePayload — mutations + traceLogs', () => {
  it('ignores non-array values defensively', () => {
    cap.process({
      mutations: 'not-an-array' as unknown,
      traceLogs: { obj: 'not-an-array' } as unknown
    })
    expect(cap.mutations).toEqual([])
    expect(cap.traceLogs).toEqual([])
  })

  it('pushes valid arrays and broadcasts on their respective scopes', () => {
    cap.process({
      mutations: [
        { type: 'childList', addedNodes: [], removedNodes: [], timestamp: 1 }
      ],
      traceLogs: ['first', 'second']
    })
    expect(cap.mutations).toHaveLength(1)
    expect(cap.traceLogs).toEqual(['first', 'second'])
    expect(cap.upstream.find((u) => u.scope === 'mutations')).toBeDefined()
    expect(cap.upstream.find((u) => u.scope === 'logs')).toBeDefined()
  })
})

describe('processTracePayload — DOM anchor attribution', () => {
  const anchor = (timestamp: number, url = 'https://example.com/next') => ({
    type: 'childList',
    url,
    addedNodes: [{ tag: 'html' }],
    removedNodes: [],
    timestamp
  })
  const cmd = (timestamp: number) => ({ command: 'click', args: [], timestamp })

  it('pulls the anchor onto the navigation still in flight', () => {
    // Adapter stamps commands at invocation, so the navigate's row ends before
    // the destination document exists and would replay the page it left.
    cap.commandsLog.push(cmd(1000))
    cap.process({ mutations: [anchor(1250)] })
    expect(cap.mutations[0]!.timestamp).toBe(1000)
  })

  it('leaves the anchor alone once a command has completed after it', () => {
    // Adapter stamps commands at completion: the navigate finished after the
    // document was born, so its row already resolves this anchor. Pulling it
    // back would hand the new page's DOM to actions still on the old one.
    cap.commandsLog.push(cmd(1000), cmd(1400))
    cap.process({ mutations: [anchor(1250)] })
    expect(cap.mutations[0]!.timestamp).toBe(1250)
  })

  it('leaves the anchor alone when every command completed after it', () => {
    cap.commandsLog.push(cmd(1400))
    cap.process({ mutations: [anchor(1250)] })
    expect(cap.mutations[0]!.timestamp).toBe(1250)
  })

  it('never pulls an anchor ahead of the document it replaces', () => {
    cap.mutations.push({
      type: 'attributes',
      target: '7',
      addedNodes: [],
      removedNodes: [],
      timestamp: 1100
    })
    cap.commandsLog.push(cmd(1000))
    cap.process({ mutations: [anchor(1250)] })
    expect(cap.mutations[1]!.timestamp).toBe(1100)
  })

  it('leaves observed diffs untouched', () => {
    cap.commandsLog.push(cmd(1000))
    cap.process({
      mutations: [
        {
          type: 'attributes',
          target: '35',
          addedNodes: [],
          removedNodes: [],
          timestamp: 1250
        }
      ]
    })
    expect(cap.mutations[0]!.timestamp).toBe(1250)
  })
})

describe('captureSource', () => {
  it('caches by file path — second read is a no-op', async () => {
    const filePath = new URL(import.meta.url).pathname
    await cap.captureSource(filePath)
    await cap.captureSource(filePath)
    expect(cap.upstream.filter((u) => u.scope === 'sources')).toHaveLength(1)
    expect(cap.sources.size).toBe(1)
  })

  it('calls onSourceReadError when the file is missing (no broadcast)', async () => {
    const errors: Array<{ file: string; err: unknown }> = []
    class Hooked extends TestSessionCapturer {
      protected override onSourceReadError(file: string, err: unknown) {
        errors.push({ file, err })
      }
    }
    const c = new Hooked()
    await c.captureSource('/totally/missing/path.ts')
    expect(errors).toHaveLength(1)
    expect(c.sources.size).toBe(0)
    expect(c.upstream.find((u) => u.scope === 'sources')).toBeUndefined()
  })
})

describe('a row replaced after another came in the same millisecond', () => {
  it('replaces itself, never the other', () => {
    const read = { command: 'getTitle', args: [], timestamp: 5 }
    const check = { command: 'assert.equal', args: [], timestamp: 5 }
    cap.sendCommand(read)
    cap.sendCommand(check)
    cap.sendReplaceCommand(5, { ...read, screenshot: 'late' })

    const sent = cap.upstream.map(({ data }) => data)
    const [first, second] = sent.slice(-3) as CommandLog[][]
    const { oldTimestamp, command } = sent[
      sent.length - 1
    ] as ReplaceCommandWsPayload
    expect(
      replaceCommand([...first!, ...second!], oldTimestamp, command).map(
        (row) => [row.command, row.screenshot]
      )
    ).toEqual([
      ['getTitle', 'late'],
      ['assert.equal', undefined]
    ])
  })
})

describe('sendCommand', () => {
  it('strips internal _id from the broadcast payload', () => {
    cap.sendCommand({ _id: 42, command: 'click', args: [], timestamp: 1 })
    const sent = cap.upstream.find((u) => u.scope === 'commands')!
    const payload = (sent.data as Array<Record<string, unknown>>)[0]
    expect(payload._id).toBeUndefined()
    expect(payload.command).toBe('click')
  })

  it('auto-allocates _id when omitted', () => {
    const id = cap.sendCommand({ command: 'click', args: [], timestamp: 1 })
    expect(id).toBeTypeOf('number')
    expect(cap.sendCommand({ command: 'b', args: [], timestamp: 1 })).toBe(
      id + 1
    )
  })

  // A rerun child's rows join its parent's in the backend, and test workers share one dashboard.
  it('numbers each capturer apart, so an id names one row across processes', () => {
    const other = new TestSessionCapturer()
    const first = cap.sendCommand({ command: 'a', args: [], timestamp: 1 })
    const second = other.sendCommand({ command: 'a', args: [], timestamp: 1 })
    expect(Number.isSafeInteger(first)).toBe(true)
    expect(second).not.toBe(first)
  })

  it('de-dupes — second call with same _id is a no-op', () => {
    cap.sendCommand({ _id: 7, command: 'a', args: [], timestamp: 1 })
    cap.sendCommand({ _id: 7, command: 'b', args: [], timestamp: 2 })
    expect(cap.upstream.filter((u) => u.scope === 'commands')).toHaveLength(1)
  })
})

describe('failLastAction', () => {
  const boom = { name: 'Error', message: 'boom' }

  it('marks the most-recent action of the test when it has no error', () => {
    cap.commandsLog.push({
      command: 'expect.toBeExisting',
      args: [],
      timestamp: 1,
      testUid: 't1'
    })
    expect(cap.failLastAction('t1', boom)).toBe(true)
    expect(cap.commandsLog[0]!.error).toEqual(boom)
  })

  it('does not bleed onto an earlier passing action when the latest one already failed', () => {
    // Regression: a failing expect matcher is captured as its own row via
    // afterAssertion, so failLastAction must stop at it — NOT stamp the error
    // onto the preceding passing assertion (the toBeExisting-shown-red bug).
    const matcherErr = { name: 'Error', message: 'to have text' }
    cap.commandsLog.push(
      { command: 'expect.toBeExisting', args: [], timestamp: 1, testUid: 't1' },
      {
        command: 'expect.toHaveText',
        args: [],
        timestamp: 2,
        testUid: 't1',
        error: matcherErr
      }
    )
    expect(cap.failLastAction('t1', boom)).toBe(false)
    expect(cap.commandsLog[0]!.error).toBeUndefined()
    expect(cap.commandsLog[1]!.error).toEqual(matcherErr)
  })

  it('leaves the action before a lookup that already carries the failure', () => {
    cap.commandsLog.push(
      { command: 'url', args: [], timestamp: 1, testUid: 't1' },
      { command: '$', args: ['a'], timestamp: 2, testUid: 't1', error: boom }
    )
    expect(cap.failLastAction('t1', { ...boom })).toBe(false)
    expect(cap.commandsLog[0]!.error).toBeUndefined()
  })

  it('ignores actions belonging to a different test', () => {
    cap.commandsLog.push({
      command: 'expect.toBeExisting',
      args: [],
      timestamp: 1,
      testUid: 'other'
    })
    expect(cap.failLastAction('t1', boom)).toBe(false)
    expect(cap.commandsLog[0]!.error).toBeUndefined()
  })
})

/** Selenium's own `getCapabilities()` is async, so the answer has to come from
 *  the capabilities the adapter already published. */
describe('SessionCapturerBase.isNativeAppSession', () => {
  const withCapabilities = (capabilities: unknown) => {
    const capturer = new TestSessionCapturer()
    capturer.metadata = { capabilities } as never
    return capturer
  }

  it('is true for a session that named no browser', () => {
    expect(
      withCapabilities({ platformName: 'Android', 'appium:app': '/a.apk' })
        .isNativeAppSession
    ).toBe(true)
  })

  it('is false for a phone running a browser', () => {
    expect(
      withCapabilities({ platformName: 'Android', browserName: 'Chrome' })
        .isNativeAppSession
    ).toBe(false)
  })

  it('is false before the adapter has published any metadata', () => {
    expect(new TestSessionCapturer().isNativeAppSession).toBe(false)
  })

  it('follows a merged metadata fragment', () => {
    // The adapters publish through `mergeMetadata`, so the answer has to track
    // it rather than being read once at construction.
    const capturer = new TestSessionCapturer()
    expect(capturer.isNativeAppSession).toBe(false)

    capturer.mergeMetadata({
      capabilities: { platformName: 'iOS', 'appium:app': '/a.app' }
    } as never)

    expect(capturer.isNativeAppSession).toBe(true)
  })
})

/** The per-action capture reads a native app's page source by its platform. */
describe('SessionCapturerBase.nativeApp', () => {
  const withCapabilities = (capabilities: unknown) => {
    const capturer = new TestSessionCapturer()
    capturer.metadata = { capabilities } as never
    return capturer
  }

  it('names the platform of a native app', () => {
    expect(
      withCapabilities({ platformName: 'iOS', 'appium:app': '/a.app' })
        .nativeApp
    ).toEqual({ platform: 'ios' })
    expect(
      withCapabilities({ platformName: 'Android', 'appium:app': '/a.apk' })
        .nativeApp
    ).toEqual({ platform: 'android' })
  })

  it('names no platform for an app on a platform with no device frame', () => {
    expect(
      withCapabilities({
        platformName: 'mac',
        'appium:automationName': 'Mac2'
      }).nativeApp
    ).toEqual({ platform: undefined })
  })

  it('is undefined for a browser session', () => {
    expect(
      withCapabilities({ platformName: 'Android', browserName: 'Chrome' })
        .nativeApp
    ).toBeUndefined()
    expect(new TestSessionCapturer().nativeApp).toBeUndefined()
  })
})

describe('processTracePayload network ids', () => {
  it('replaces a row re-sent under the same id instead of listing it twice', () => {
    class Capturer extends SessionCapturerBase {
      ingest(payload: unknown) {
        this.processTracePayload(payload as never)
      }
    }
    const capturer = new Capturer({})
    const row = (id: string, status?: number) => ({
      id,
      url: 'https://x/a',
      method: 'GET',
      type: 'fetch' as const,
      timestamp: 1,
      startTime: 1,
      ...(status ? { status } : {})
    })
    try {
      capturer.ingest({ networkRequests: [row('r1')] })
      capturer.ingest({ networkRequests: [row('r1', 200), row('r2')] })
      expect(capturer.networkRequests.map((r) => [r.id, r.status])).toEqual([
        ['r1', 200],
        ['r2', undefined]
      ])
    } finally {
      capturer.cleanup()
    }
  })
})

describe('recordNetworkRequests', () => {
  const row = (id: string, status?: number) => ({
    id,
    url: 'https://x/a',
    method: 'GET',
    type: 'fetch' as const,
    timestamp: 1,
    startTime: 1,
    ...(status ? { status } : {})
  })

  it('replaces a row re-sent under the same id instead of listing it twice', () => {
    cap.recordNetworkRequests([row('r1')])
    cap.recordNetworkRequests([row('r1', 200), row('r2')])
    expect(cap.networkRequests.map((r) => [r.id, r.status])).toEqual([
      ['r1', 200],
      ['r2', undefined]
    ])
  })

  it('sends one upstream message per call', () => {
    const rows = [row('r1'), row('r2')]
    cap.recordNetworkRequests(rows)
    expect(cap.upstream).toEqual([{ scope: 'networkRequests', data: rows }])
  })

  it('sends nothing for an empty batch', () => {
    cap.recordNetworkRequests([])
    expect(cap.upstream).toEqual([])
    expect(cap.networkRequests).toEqual([])
  })
})

describe('releaseBefore', () => {
  const row = (id: string, status?: number) => ({
    id,
    url: `https://x/${id}`,
    method: 'GET',
    type: 'fetch' as const,
    timestamp: 1,
    startTime: 1,
    ...(status ? { status } : {})
  })
  const point = (overrides: Partial<Record<string, number>> = {}) => ({
    commands: 0,
    console: 0,
    network: 0,
    mutations: 0,
    traceLogs: 0,
    time: 0,
    ...overrides
  })

  it('drops the front of each list and counts what it dropped', () => {
    cap.commandsLog.push(
      { command: 'a', args: [], timestamp: 1 },
      { command: 'b', args: [], timestamp: 2 }
    )
    cap.consoleLogs.push(
      { type: 'log', args: ['x'], timestamp: 1, source: 'test' },
      { type: 'log', args: ['y'], timestamp: 2, source: 'test' }
    )
    cap.traceLogs.push('first', 'second')
    cap.releaseBefore(point({ commands: 1, console: 2, traceLogs: 1 }))
    expect(cap.commandsLog.map((c) => c.command)).toEqual(['b'])
    expect(cap.consoleLogs).toEqual([])
    expect(cap.traceLogs).toEqual(['second'])
    expect(cap.released).toEqual({ commands: 1, console: 2, network: 0 })
  })

  it('updates a kept request at its new index and ignores a released one', () => {
    cap.recordNetworkRequests([row('r1'), row('r2')])
    cap.releaseBefore(point({ network: 1 }))
    // r1 went out with a written slice; its late response must not join the next one.
    cap.recordNetworkRequests([row('r1', 200), row('r2', 204), row('r3')])
    expect(cap.networkRequests.map((r) => [r.id, r.status])).toEqual([
      ['r2', 204],
      ['r3', undefined]
    ])
    expect(cap.released.network).toBe(1)
  })

  it('keeps the released mutations as the floor for anchor attribution', () => {
    cap.mutations.push({
      type: 'attributes',
      target: '7',
      addedNodes: [],
      removedNodes: [],
      timestamp: 1100
    })
    cap.releaseBefore(point({ mutations: 1 }))
    cap.commandsLog.push({ command: 'click', args: [], timestamp: 1000 })
    cap.process({
      mutations: [
        {
          type: 'childList',
          url: 'https://example.com/next',
          addedNodes: [{ tag: 'html' }],
          removedNodes: [],
          timestamp: 1250
        }
      ]
    })
    expect(cap.mutations[0]!.timestamp).toBe(1100)
  })
})

describe('processTracePayload network ids at scale', () => {
  it('keeps each request one row without rescanning the recording', () => {
    class Capturer extends SessionCapturerBase {
      ingest(payload: unknown) {
        this.processTracePayload(payload as never)
      }
    }
    const capturer = new Capturer({})
    const row = (id: string, status?: number) => ({
      id,
      url: `https://x/${id}`,
      method: 'GET',
      type: 'fetch' as const,
      timestamp: 1,
      startTime: 1,
      ...(status ? { status } : {})
    })
    try {
      const batch = Array.from({ length: 20000 }, (_, i) => row(`r${i}`))
      const scans = vi.spyOn(Array.prototype, 'findIndex')
      capturer.ingest({ networkRequests: batch })
      capturer.ingest({ networkRequests: [row('r7', 204)] })
      expect(scans).not.toHaveBeenCalled()
      scans.mockRestore()
      expect(capturer.networkRequests).toHaveLength(20000)
      expect(capturer.networkRequests[7].status).toBe(204)
      // A row an adapter replaced by index keeps resolving to the same slot.
      capturer.networkRequests[9] = {
        ...capturer.networkRequests[9],
        status: 500
      }
      capturer.ingest({ networkRequests: [row('r9', 200)] })
      expect(capturer.networkRequests).toHaveLength(20000)
      expect(capturer.networkRequests[9].status).toBe(200)
      // A row that moved since it was indexed is still found, not appended again.
      capturer.networkRequests.splice(0, 1)
      capturer.ingest({ networkRequests: [row('r9', 201)] })
      expect(capturer.networkRequests).toHaveLength(19999)
      expect(capturer.networkRequests[8].status).toBe(201)
    } finally {
      capturer.cleanup()
    }
  })
})

describe('processTracePayload: page resources', () => {
  const css = {
    url: 'https://x/site.css',
    kind: 'stylesheet',
    mimeType: 'text/css',
    data: 'cHt9',
    size: 3
  }

  it('keeps each stored resource once for the trace writer and sends none upstream', () => {
    cap.process({
      pageResources: [css, { url: 'broken' }],
      resourceReReads: [{ url: css.url, startedAt: 5, loadedAt: 1 }],
      pendingResources: 2
    })
    cap.process({ pageResources: [css], pendingResources: 0 })

    expect(cap.pageResources).toEqual([css])
    expect(cap.resourceReReads).toEqual([
      { url: css.url, startedAt: 5, loadedAt: 1 }
    ])
    expect(cap.pageResourceStore.pending).toBe(0)
    expect(cap.upstream.map((u) => u.scope)).not.toContain('pageResources')
  })
})

describe('recordNetworkRequests: one row per fetch when BiDi and the page both report it', () => {
  const T0 = 1_800_000_000_000
  const bidiRow = (extra: Partial<NetworkRequest> = {}): NetworkRequest => ({
    id: 'bidi-7',
    url: 'https://site.test/api/user',
    method: 'GET',
    type: 'fetch',
    timestamp: T0 + 3,
    startTime: T0 + 2,
    wallTime: T0 + 2,
    ...extra
  })
  const pageRow = (extra: Partial<NetworkRequest> = {}): NetworkRequest => ({
    id: 'page-1',
    url: '/api/user',
    method: 'GET',
    type: 'fetch',
    status: 200,
    timestamp: T0,
    startTime: 120,
    endTime: 180,
    requestBody: 'q=1',
    responseBody: '{"name":"Ada"}',
    ...extra
  })
  const sent = () =>
    cap.upstream
      .filter((u) => u.scope === 'networkRequests')
      .flatMap((u) => u.data as NetworkRequest[])

  it('folds a page row into the BiDi row listed before it, keeping the driver id and timing', () => {
    cap.recordNetworkRequests([bidiRow()])
    cap.process({ networkRequests: [pageRow()] })

    expect(cap.networkRequests).toEqual([
      { ...bidiRow(), requestBody: 'q=1', responseBody: '{"name":"Ada"}' }
    ])
    expect(sent().map((r) => [r.id, r.responseBody])).toEqual([
      ['bidi-7', undefined],
      ['bidi-7', '{"name":"Ada"}']
    ])
  })

  it('keeps the bodies when BiDi rebuilds its row on the response', () => {
    cap.recordNetworkRequests([bidiRow()])
    cap.process({ networkRequests: [pageRow()] })
    cap.recordNetworkRequests([bidiRow({ status: 200, endTime: T0 + 60 })])

    expect(cap.networkRequests).toHaveLength(1)
    expect(cap.networkRequests[0]).toMatchObject({
      id: 'bidi-7',
      status: 200,
      responseBody: '{"name":"Ada"}'
    })
  })

  it('lists the BiDi row under the page row it arrived after, so neither id is listed twice', () => {
    cap.process({ networkRequests: [pageRow()] })
    cap.recordNetworkRequests([bidiRow()])
    cap.recordNetworkRequests([bidiRow({ status: 200 })])

    expect(cap.networkRequests).toEqual([
      {
        ...bidiRow({ status: 200 }),
        id: 'page-1',
        requestBody: 'q=1',
        responseBody: '{"name":"Ada"}'
      }
    ])
    expect(new Set(sent().map((r) => r.id))).toEqual(new Set(['page-1']))
  })

  it('pairs each call to one URL with its own BiDi row', () => {
    cap.recordNetworkRequests([
      bidiRow({ id: 'b1', wallTime: T0 }),
      bidiRow({ id: 'b2', wallTime: T0 + 500 })
    ])
    cap.process({
      networkRequests: [
        pageRow({ id: 'p2', timestamp: T0 + 501, responseBody: 'second' }),
        pageRow({ id: 'p1', timestamp: T0 + 1, responseBody: 'first' })
      ]
    })

    expect(cap.networkRequests.map((r) => [r.id, r.responseBody])).toEqual([
      ['b1', 'first'],
      ['b2', 'second']
    ])
  })

  it('holds a page row while a driver serves, until its driver row takes the bodies under the driver id', () => {
    cap.process({ networkRequests: [pageRow()] }, { driverServesNetwork: true })
    expect(cap.networkRequests).toEqual([])
    cap.recordNetworkRequests([bidiRow()])

    expect(cap.networkRequests).toEqual([
      { ...bidiRow(), requestBody: 'q=1', responseBody: '{"name":"Ada"}' }
    ])
  })

  it('lists a page row alone when no driver serves and no driver row is its twin', () => {
    cap.recordNetworkRequests([bidiRow({ url: 'https://site.test/api/other' })])
    cap.process({ networkRequests: [pageRow()] })

    expect(cap.networkRequests.map((r) => r.id)).toEqual(['bidi-7', 'page-1'])
  })
})

describe('processTracePayload: order events', () => {
  it('keeps and forwards the order events a drain carries', () => {
    const capturer = new TestSessionCapturer()
    const events = [
      {
        doc: 1,
        seq: 1,
        t: 10,
        kind: 'answer',
        method: 'GET',
        url: '/user',
        call: 0
      },
      {
        doc: 1,
        seq: 2,
        t: 12,
        kind: 'timer',
        timer: 3,
        delay: 150,
        repeat: false
      }
    ]
    capturer.process({ orderEvents: events })
    expect(capturer.upstream).toContainEqual({
      scope: 'orderEvents',
      data: events
    })
    expect(capturer.orderEvents).toEqual(events)
  })

  it("notes the requests a page's guard refused for the run's replay", () => {
    const capturer = new TestSessionCapturer()
    const before = replayBlockedRequests().length
    capturer.process({ replayBlocked: ['GET https://site.test/extra'] })
    expect(replayBlockedRequests().slice(before)).toEqual([
      'GET https://site.test/extra'
    ])
  })

  it('sends nothing for a drain without order events', () => {
    const capturer = new TestSessionCapturer()
    capturer.process({ orderEvents: [] })
    capturer.process({})
    expect(capturer.upstream.some((m) => m.scope === 'orderEvents')).toBe(false)
    expect(capturer.orderEvents).toEqual([])
  })
})
