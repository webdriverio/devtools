// @vitest-environment happy-dom
//
// DataManagerController is the app's state hub: every panel reads it through a
// `@lit/context` provider, and everything it publishes arrives as a WS frame.
// So the tests drive it the way the backend does — a socket message in, a
// provider value out — rather than calling its private handlers. The socket and
// the trace-probe fetch are the only two things stubbed; the rest of the path
// (parse → scope dispatch → merge helpers → provider) is the real code.

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactiveController, ReactiveControllerHost } from 'lit'
import {
  BASELINE_WS_SCOPE,
  TRACE_API,
  TraceType,
  WS_SCOPE,
  type CommandLog,
  type NetworkRequest,
  type PreservedAttempt,
  type TraceLog,
  type TracePlayerData,
  type WsMessageScope
} from '@wdio/devtools-shared'
// eslint-disable-next-line no-restricted-imports -- builds a zip as an adapter does; app source never writes one
import { writeTraceZip } from '@wdio/devtools-trace/trace-exporter'

import { RUN_ALL_UID } from '../src/components/sidebar/constants.js'
import { CACHE_ID } from '../src/controller/constants.js'
import { DataManagerController } from '../src/controller/DataManager.js'
import type { TraceArchiveClient } from '../src/controller/trace-archive.js'
import { rerunState } from '../src/controller/rerunState.js'
import type {
  SuiteStatsFragment,
  TestStatsFragment
} from '../src/controller/types.js'

const LOGIN_URL = 'https://the-internet.herokuapp.com/login'
const RUN_START = 1_700_000_000_000
const SESSION = 'session-a'

/** Host stand-in: a real element (the providers listen on it) that never runs
 *  the controller lifecycle itself, so each test decides when to connect. */
class StubHost extends HTMLElement implements ReactiveControllerHost {
  readonly controllers: ReactiveController[] = []
  updateRequests = 0

  addController(controller: ReactiveController) {
    this.controllers.push(controller)
  }

  removeController(controller: ReactiveController) {
    const index = this.controllers.indexOf(controller)
    if (index !== -1) {
      this.controllers.splice(index, 1)
    }
  }

  requestUpdate() {
    this.updateRequests++
  }

  get updateComplete(): Promise<boolean> {
    return Promise.resolve(true)
  }
}
customElements.define('data-manager-stub-host', StubHost)

/** Stands in for the backend's `/client` socket: the controller attaches its
 *  message listener on `open`, so frames are only delivered after that. */
class FakeSocket {
  static opened: FakeSocket[] = []
  readonly #listeners = new Map<string, ((event: unknown) => void)[]>()
  closed = false

  constructor(readonly url: string) {
    FakeSocket.opened.push(this)
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener])
  }

  removeEventListener() {}

  close() {
    this.closed = true
  }

  #emit(type: string, event: unknown) {
    for (const listener of this.#listeners.get(type) ?? []) {
      listener(event)
    }
  }

  connectionOpened() {
    this.#emit('open', { type: 'open' })
  }

  connectionErrored() {
    this.#emit('error', { type: 'error' })
  }

  /** One WS frame, serialized exactly as the backend broadcasts it. */
  deliver(scope: WsMessageScope | 'screencast', data: unknown) {
    this.#emit('message', { data: JSON.stringify({ scope, data }) })
  }

  deliverRaw(payload: string) {
    this.#emit('message', { data: payload })
  }
}

interface Harness {
  host: StubHost
  manager: DataManagerController
  /** The client socket, absent when the trace probe put the app in player mode. */
  socket: FakeSocket | undefined
  deliver: (scope: WsMessageScope | 'screencast', data: unknown) => void
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

let traceProbe: () => Promise<unknown>
let fetchedUrls: string[]
let warnings: string[]

/** The trace-probe response shape the controller reads: `ok`, `status`,
 *  `json()` and `blob()` only, typed as the parts used rather than a full
 *  `Response` fake. */
function probeResponse(status: number, body?: unknown, blob?: Blob) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    blob: () => Promise.resolve(blob)
  }
}

/** `show-trace` serving `zip` as a run of one: the listing, then the zip's bytes. */
function serveOne(zip: Blob): () => Promise<unknown> {
  return () =>
    Promise.resolve(
      fetchedUrls[fetchedUrls.length - 1] === TRACE_API.run
        ? probeResponse(200, {
            traces: [{ path: 'trace.zip', url: '/api/trace/zip/0' }]
          })
        : probeResponse(200, undefined, zip)
    )
}

const dirs: string[] = []

async function recordedZip(): Promise<Blob> {
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'served-trace-'))
  dirs.push(outputDir)
  const zip = await writeTraceZip(
    {
      mutations: [],
      traceLogs: [],
      consoleLogs: [],
      networkRequests: [],
      commandsLog: [
        {
          command: 'url',
          args: [LOGIN_URL],
          timestamp: RUN_START + 1000,
          screenshot: btoa('frame')
        }
      ],
      sources: new Map(),
      metadata: { type: TraceType.Testrunner, sessionId: SESSION },
      startWallTime: RUN_START
    },
    { outputDir, sessionId: SESSION }
  )
  return new Blob([new Uint8Array(await fs.readFile(zip))])
}

async function boot(
  options: { served?: Blob; probeFails?: boolean } = {}
): Promise<Harness> {
  if (options.probeFails) {
    traceProbe = () => Promise.reject(new Error('no trace server'))
  } else if (options.served) {
    traceProbe = serveOne(options.served)
  } else {
    traceProbe = () => Promise.resolve(probeResponse(204))
  }

  const host = document.createElement('data-manager-stub-host') as StubHost
  document.body.append(host)
  const manager = new DataManagerController(host)
  manager.hostConnected()
  await nextTask()

  const socket = FakeSocket.opened[FakeSocket.opened.length - 1]
  socket?.connectionOpened()
  return {
    host,
    manager,
    socket,
    deliver: (scope, data) => socket?.deliver(scope, data)
  }
}

function command(overrides: Partial<CommandLog> = {}): CommandLog {
  return {
    command: 'click',
    args: ['#submit'],
    timestamp: RUN_START,
    ...overrides
  }
}

function request(overrides: Partial<NetworkRequest> = {}): NetworkRequest {
  return {
    id: 'req-1',
    url: LOGIN_URL,
    method: 'GET',
    status: 200,
    timestamp: RUN_START,
    ...overrides
  } as NetworkRequest
}

function test(
  uid: string,
  overrides: Partial<TestStatsFragment> = {}
): TestStatsFragment {
  return {
    uid,
    title: uid,
    fullTitle: `login page ${uid}`,
    file: '/specs/login.e2e.ts',
    state: 'passed',
    ...overrides
  }
}

function suite(
  uid: string,
  overrides: Partial<SuiteStatsFragment> = {}
): SuiteStatsFragment {
  return {
    uid,
    title: uid,
    fullTitle: uid,
    file: '/specs/login.e2e.ts',
    start: new Date(RUN_START),
    tests: [],
    suites: [],
    ...overrides
  } as SuiteStatsFragment
}

/** A `suites` frame as the reporter sends it: chunks keyed by root-suite uid. */
const suitesFrame = (...roots: SuiteStatsFragment[]) =>
  roots.map((root) => ({ [root.uid]: root }))

function attempt(overrides: Partial<PreservedAttempt> = {}): PreservedAttempt {
  return {
    testUid: 'login-test',
    scope: 'test',
    capturedAt: RUN_START + 5000,
    window: { start: RUN_START, end: RUN_START + 4000 },
    test: { title: 'fills the login form', state: 'failed' },
    commands: [command({ command: 'url', args: [LOGIN_URL] })],
    consoleLogs: [],
    networkRequests: [],
    mutations: [],
    sources: {},
    ...overrides
  }
}

function traceLog(overrides: Partial<TraceLog> = {}): TraceLog {
  return {
    mutations: [],
    logs: ['run finished'],
    consoleLogs: [],
    networkRequests: [request()],
    metadata: { sessionId: SESSION, type: TraceType.Testrunner },
    commands: [command()],
    sources: { '/specs/login.e2e.ts': 'await browser.url(url)' },
    // A fragment stands in for the full SuiteStats: the app reads only these fields.
    suites: suitesFrame(suite('login-suite')) as TraceLog['suites'],
    ...overrides
  }
}

const playerData = (
  overrides: Partial<TracePlayerData> = {}
): TracePlayerData => ({
  trace: traceLog(),
  frames: [{ timestamp: RUN_START, entry: 'resources/frame.png' }],
  startTime: RUN_START,
  duration: 4000,
  ...overrides
})

/** Every root suite the app publishes, flattened out of the keyed chunks. */
const publishedSuites = (
  manager: DataManagerController
): SuiteStatsFragment[] =>
  (manager.suitesContextProvider.value || []).flatMap((chunk) =>
    Object.values(chunk)
  )

const publishedUids = (manager: DataManagerController): string[] =>
  (manager.suitesContextProvider.value || []).flatMap((chunk) =>
    Object.keys(chunk)
  )

beforeEach(() => {
  FakeSocket.opened = []
  fetchedUrls = []
  warnings = []
  rerunState.activeRerunSuiteUid = undefined
  rerunState.isTopLevelRerun = false
  localStorage.clear()
  document.body.innerHTML = ''
  traceProbe = () => Promise.resolve(probeResponse(204))
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('fetch', (url: string) => {
    fetchedUrls.push(String(url))
    return traceProbe()
  })
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await Promise.all(
    dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))
  )
})

describe('DataManagerController', () => {
  describe('loadPlayerData', () => {
    function fakeArchive(
      onRead: (name: string) => Promise<Blob> = () =>
        Promise.resolve(new Blob(['body']))
    ) {
      const state = { closed: false }
      const archive: TraceArchiveClient = {
        open: () => Promise.reject(new Error('unused')),
        read: onRead,
        close: () => {
          state.closed = true
        }
      }
      return { archive, state }
    }

    it('never caches a player trace in browser storage', async () => {
      const host = document.createElement('data-manager-stub-host') as StubHost
      const manager = new DataManagerController(host)

      await manager.loadPlayerData(playerData(), fakeArchive().archive)

      expect(localStorage.getItem(CACHE_ID)).toBeNull()
      expect(manager.framesContextProvider.value).toEqual(playerData().frames)
    })

    it('reads from the shown trace’s archive and closes it when the next trace loads', async () => {
      const host = document.createElement('data-manager-stub-host') as StubHost
      const manager = new DataManagerController(host)
      const first = fakeArchive()

      await manager.loadPlayerData(
        playerData({ responseBodies: { 'req-1': 'resources/body' } }),
        first.archive
      )
      const shown = manager.playerArchiveContextProvider.value!
      expect(shown.responseBodies).toEqual({ 'req-1': 'resources/body' })
      expect(await shown.entries.text('resources/body')).toBe('body')

      await manager.loadPlayerData(playerData(), fakeArchive().archive)

      expect(first.state.closed).toBe(true)
    })

    it('keeps the shown trace reading its own archive while the next one loads', async () => {
      const host = document.createElement('data-manager-stub-host') as StubHost
      const manager = new DataManagerController(host)
      const shownReads: string[] = []
      const nextReads: string[] = []
      await manager.loadPlayerData(
        playerData(),
        fakeArchive((name) => {
          shownReads.push(name)
          return Promise.resolve(new Blob(['shown']))
        }).archive
      )
      const shown = manager.playerArchiveContextProvider.value!
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      const next = fakeArchive((name) => {
        nextReads.push(name)
        return gate.then(() => new Blob(['p{}']))
      })
      const loading = manager.loadPlayerData(
        playerData({
          pageResources: [
            {
              url: 'https://site.test/a.css',
              kind: 'stylesheet',
              mimeType: 'text/css',
              entry: 'resources/css',
              size: 3
            }
          ]
        }),
        next.archive
      )

      expect(await shown.entries.text('resources/frame.png')).toBe('shown')
      release()
      await loading

      expect(shownReads).toEqual(['resources/frame.png'])
      expect(nextReads).toEqual(['resources/css'])
    })

    it('drops a trace whose page resources finish reading after a newer one loaded', async () => {
      const host = document.createElement('data-manager-stub-host') as StubHost
      const manager = new DataManagerController(host)
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      const slow = fakeArchive(() => gate.then(() => new Blob(['p{}'])))
      const stale = manager.loadPlayerData(
        playerData({
          trace: traceLog({ logs: ['stale'] }),
          pageResources: [
            {
              url: 'https://site.test/a.css',
              kind: 'stylesheet',
              mimeType: 'text/css',
              entry: 'resources/css',
              size: 3
            }
          ]
        }),
        slow.archive
      )

      await manager.loadPlayerData(
        playerData({ trace: traceLog({ logs: ['newer'] }) }),
        fakeArchive().archive
      )
      release()
      await stale

      expect(manager.logsContextProvider.value).toEqual(['newer'])
      expect(slow.state.closed).toBe(true)
    })
  })

  describe('bootstrap', () => {
    it('probes the trace endpoint before opening a live socket', async () => {
      await boot()

      expect(fetchedUrls).toEqual([TRACE_API.run, TRACE_API.get])
      expect(FakeSocket.opened).toHaveLength(1)
      expect(FakeSocket.opened[0].url).toContain('/client')
    })

    it('lists the zips show-trace serves as a run instead of connecting to a socket', async () => {
      const listing = {
        traces: [
          { path: 'run/a/trace.zip', url: '/api/trace/zip/0' },
          { path: 'run/b/trace.zip', url: '/api/trace/zip/1' }
        ]
      }
      traceProbe = () =>
        Promise.resolve(
          fetchedUrls[fetchedUrls.length - 1] === TRACE_API.run
            ? { ok: true, status: 200, json: () => Promise.resolve(listing) }
            : probeResponse(204)
        )
      const opened: string[][] = []
      const host = document.createElement('data-manager-stub-host') as StubHost
      const manager = new DataManagerController(host)
      manager.onServedRun = (sources) =>
        opened.push(sources.map(({ path }) => path))
      manager.hostConnected()
      await vi.waitFor(() => expect(opened).toHaveLength(1))

      expect(fetchedUrls).toEqual([TRACE_API.run])
      expect(opened[0]).toEqual(['run/a/trace.zip', 'run/b/trace.zip'])
      expect(manager.playerMode).toBe(true)
      expect(FakeSocket.opened).toHaveLength(0)
    })

    it('connects to the socket when nothing serves a run', async () => {
      const host = document.createElement('data-manager-stub-host') as StubHost
      const manager = new DataManagerController(host)
      manager.onServedRun = () => {}
      manager.hostConnected()
      await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(1))

      expect(fetchedUrls).toEqual([TRACE_API.run, TRACE_API.get])
      expect(manager.playerMode).toBe(false)
    })

    it('plays the whole payload an older backend serves when it lists no zips', async () => {
      const image = btoa('old frame')
      const legacy = {
        ...playerData(),
        trace: traceLog({ commands: [command({ screenshot: image })] }),
        frames: [{ timestamp: RUN_START, screenshot: image }]
      }
      traceProbe = () =>
        Promise.resolve(
          fetchedUrls[fetchedUrls.length - 1] === TRACE_API.get
            ? probeResponse(200, legacy)
            : probeResponse(204)
        )
      const host = document.createElement('data-manager-stub-host') as StubHost
      const manager = new DataManagerController(host)
      manager.hostConnected()
      await vi.waitFor(() => expect(manager.hasConnection).toBe(true))

      expect(fetchedUrls).toEqual([TRACE_API.run, TRACE_API.get])
      expect(manager.playerMode).toBe(true)
      expect(FakeSocket.opened).toHaveLength(0)
      expect(manager.commandsContextProvider.value[0]?.screenshot).toBe(image)
      const [frame] = manager.framesContextProvider.value
      const archive = manager.playerArchiveContextProvider.value!
      expect(await archive.entries.text(frame!.entry)).toBe('old frame')
    })

    it('reports a connection once the socket opens', async () => {
      const host = document.createElement('data-manager-stub-host') as StubHost
      const manager = new DataManagerController(host)
      manager.hostConnected()
      await nextTask()

      expect(manager.hasConnection).toBe(false)

      FakeSocket.opened[0].connectionOpened()

      expect(manager.hasConnection).toBe(true)
    })

    it('ignores frames that arrive before the socket opened', async () => {
      const host = document.createElement('data-manager-stub-host') as StubHost
      const manager = new DataManagerController(host)
      manager.hostConnected()
      await nextTask()

      FakeSocket.opened[0].deliver('commands', [command()])

      expect(manager.commandsContextProvider.value).toEqual([])
    })

    it('opens a single served zip in the player instead of listing it or connecting to a socket', async () => {
      const listed: unknown[] = []
      const host = document.createElement('data-manager-stub-host') as StubHost
      traceProbe = serveOne(await recordedZip())
      const manager = new DataManagerController(host)
      manager.onServedRun = (sources) => listed.push(sources)
      manager.hostConnected()
      await vi.waitFor(() => expect(manager.hasConnection).toBe(true))

      expect(fetchedUrls).toEqual([TRACE_API.run, '/api/trace/zip/0'])
      expect(listed).toEqual([])
      expect(manager.playerMode).toBe(true)
      expect(FakeSocket.opened).toHaveLength(0)
      expect(
        manager.commandsContextProvider.value.map((c) => c.command)
      ).toEqual(['url'])
      const [frame] = manager.framesContextProvider.value
      const archive = manager.playerArchiveContextProvider.value!
      expect(await archive.entries.text(frame!.entry)).toBe('frame')
      expect(localStorage.getItem(CACHE_ID)).toBeNull()
    })

    it('stays in live mode when the probe serves no trace', async () => {
      const { manager } = await boot()

      expect(manager.playerMode).toBe(false)
      expect(manager.framesContextProvider.value).toEqual([])
    })

    it('falls back to the socket when the probe request fails', async () => {
      const { manager } = await boot({ probeFails: true })

      expect(manager.playerMode).toBe(false)
      expect(FakeSocket.opened).toHaveLength(1)
      expect(manager.hasConnection).toBe(true)
    })

    it('closes the socket when the host goes away', async () => {
      const { manager, socket } = await boot()

      manager.hostDisconnected()

      expect(socket?.closed).toBe(true)
    })

    it('replays a cached trace when the socket errors', async () => {
      const cached = traceLog({ logs: ['from the cache'] })
      localStorage.setItem(CACHE_ID, JSON.stringify(cached))
      const { manager, socket } = await boot()

      socket?.connectionErrored()

      expect(manager.logsContextProvider.value).toEqual(['from the cache'])
    })

    it('warns rather than throwing when the cache holds no trace', async () => {
      const { socket } = await boot()

      socket?.connectionErrored()

      expect(warnings.join('\n')).toContain('cached trace file')
    })
  })

  describe('accumulating execution data', () => {
    it('appends each commands frame to the ones before it', async () => {
      const { manager, deliver } = await boot()

      deliver('commands', [command({ command: 'url', timestamp: RUN_START })])
      deliver('commands', [
        command({ command: 'click', timestamp: RUN_START + 10 })
      ])

      expect(
        manager.commandsContextProvider.value?.map((entry) => entry.command)
      ).toEqual(['url', 'click'])
    })

    it('appends mutations and console logs the same way', async () => {
      const { manager, deliver } = await boot()

      deliver('mutations', [{ type: 'attributes', timestamp: RUN_START }])
      deliver('mutations', [{ type: 'childList', timestamp: RUN_START + 5 }])
      deliver('consoleLogs', [{ type: 'log', args: ['first'] }])
      deliver('consoleLogs', [{ type: 'error', args: ['second'] }])

      expect(manager.mutationsContextProvider.value).toHaveLength(2)
      expect(manager.consoleLogsContextProvider.value).toHaveLength(2)
    })

    it('replaces the runner log buffer instead of appending it', async () => {
      // The adapter resends the whole terminal buffer each time; appending would
      // duplicate every line already on screen.
      const { manager, deliver } = await boot()

      deliver('logs', ['spec started'])
      deliver('logs', ['spec started', 'spec finished'])

      expect(manager.logsContextProvider.value).toEqual([
        'spec started',
        'spec finished'
      ])
    })

    it('asks the host to re-render for every frame it accepts', async () => {
      const { host, deliver } = await boot()
      const before = host.updateRequests

      deliver('commands', [command()])

      expect(host.updateRequests).toBeGreaterThan(before)
    })

    it('swaps a command in place when the adapter reissues it', async () => {
      const { manager, deliver } = await boot()
      deliver('commands', [
        command({ command: 'getText', timestamp: RUN_START }),
        command({ command: 'click', timestamp: RUN_START + 50 })
      ])

      deliver(WS_SCOPE.replaceCommand, {
        oldTimestamp: RUN_START,
        command: command({
          command: 'expect.toHaveText',
          timestamp: RUN_START
        })
      })

      expect(
        manager.commandsContextProvider.value?.map((entry) => entry.command)
      ).toEqual(['expect.toHaveText', 'click'])
    })

    it('dedups network requests by their request id', async () => {
      const { manager, deliver } = await boot()

      deliver('networkRequests', [request({ id: 'req-1', status: 0 })])
      deliver('networkRequests', [request({ id: 'req-1', status: 302 })])

      expect(manager.networkRequestsContextProvider.value).toHaveLength(1)
      expect(manager.networkRequestsContextProvider.value?.[0].status).toBe(302)
    })

    it('keeps every request that carries no id', async () => {
      const { manager, deliver } = await boot()

      deliver('networkRequests', [request({ id: undefined })])
      deliver('networkRequests', [request({ id: undefined })])

      expect(manager.networkRequestsContextProvider.value).toHaveLength(2)
    })

    it('merges source files across frames', async () => {
      const { manager, deliver } = await boot()

      deliver('sources', { '/specs/login.e2e.ts': 'first' })
      deliver('sources', {
        '/specs/login.e2e.ts': 'second',
        '/specs/checkout.e2e.ts': 'other'
      })

      expect(manager.sourcesContextProvider.value).toEqual({
        '/specs/login.e2e.ts': 'second',
        '/specs/checkout.e2e.ts': 'other'
      })
    })
  })

  describe('metadata', () => {
    it('publishes the running session as the active metadata', async () => {
      const { manager, deliver } = await boot()

      deliver('metadata', { sessionId: SESSION, testEnv: 'chrome' })

      expect(manager.metadataContextProvider.value?.testEnv).toBe('chrome')
      expect(
        Object.keys(manager.metadataBySessionContextProvider.value ?? {})
      ).toEqual([SESSION])
    })

    it('attributes a session-less update to the session in flight', async () => {
      const { manager, deliver } = await boot()

      deliver('metadata', { sessionId: SESSION, testEnv: 'chrome' })
      deliver('metadata', { url: LOGIN_URL })

      const bySession = manager.metadataBySessionContextProvider.value ?? {}
      expect(Object.keys(bySession)).toEqual([SESSION])
      expect(manager.metadataContextProvider.value?.url).toBe(LOGIN_URL)
      expect(manager.metadataContextProvider.value?.testEnv).toBe('chrome')
    })

    it('files a session-less frame under its envelope session, not the last one seen', async () => {
      const { manager, socket } = await boot()
      const send = (data: unknown, sessionId: string) =>
        socket!.deliverRaw(
          JSON.stringify({ scope: 'metadata', data, sessionId })
        )

      send({ sessionId: 'A', testEnv: 'chrome' }, 'A')
      send({ sessionId: 'B', testEnv: 'firefox' }, 'B')
      send({ url: LOGIN_URL }, 'A')

      const bySession = manager.metadataBySessionContextProvider.value ?? {}
      expect(bySession.A?.url).toBe(LOGIN_URL)
      expect(bySession.B?.url).toBeUndefined()
    })

    it('exposes the capture type of the active session', async () => {
      const { manager, deliver } = await boot()

      expect(manager.traceType).toBe(undefined)

      deliver('metadata', { sessionId: SESSION, type: 'trace' })

      expect(manager.traceType).toBe('trace')
    })
  })

  describe('sessions on one worker', () => {
    function tagged(
      socket: FakeSocket,
      scope: WsMessageScope,
      data: unknown,
      sessionId?: string
    ) {
      socket.deliverRaw(JSON.stringify({ scope, data, sessionId }))
    }

    it('keeps untagged frames in one stream, as before', async () => {
      const { manager, deliver } = await boot()
      deliver('commands', [command({ command: 'url', timestamp: RUN_START })])
      deliver('consoleLogs', [{ type: 'log', args: ['x'] }])
      expect(manager.commandsContextProvider.value).toHaveLength(1)
      expect(manager.consoleLogsContextProvider.value).toHaveLength(1)
      expect(manager.shownSessionContextProvider.value).toBeUndefined()
    })

    it('names the tagged session the panes show, for a preserve to capture', async () => {
      const { manager, socket } = await boot()
      tagged(socket!, 'commands', [command({ command: 'a' })], 'A')
      tagged(socket!, 'commands', [command({ command: 'b' })], 'B')
      manager.setSelectedSession('A')
      expect(manager.shownSessionContextProvider.value).toBe('A')
    })

    it('shows the session a baseline was preserved from', async () => {
      const { manager, socket, deliver } = await boot()
      tagged(socket!, 'commands', [command({ command: 'a' })], 'A')
      tagged(socket!, 'commands', [command({ command: 'b' })], 'B')
      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt({ sessionId: 'A' })
      })
      expect(
        manager.commandsContextProvider.value?.map((c) => c.command)
      ).toEqual(['a'])
    })

    it('separates tagged sessions and shows the latest by default', async () => {
      const { manager, socket } = await boot()
      tagged(
        socket!,
        'commands',
        [command({ command: 'a', timestamp: 1 })],
        'A'
      )
      tagged(
        socket!,
        'commands',
        [command({ command: 'b', timestamp: 2 })],
        'B'
      )
      expect(
        manager.commandsContextProvider.value?.map((c) => c.command)
      ).toEqual(['b'])
    })

    it('shows the session the metadata dropdown shows when nothing is selected', async () => {
      const { manager, socket } = await boot()
      tagged(socket!, 'metadata', { sessionId: 'A' }, 'A')
      tagged(socket!, 'metadata', { sessionId: 'B' }, 'B')
      tagged(
        socket!,
        'commands',
        [command({ command: 'b', timestamp: 1 })],
        'B'
      )
      tagged(
        socket!,
        'commands',
        [command({ command: 'a', timestamp: 1 })],
        'A'
      )
      tagged(
        socket!,
        'commands',
        [command({ command: 'c', timestamp: 1 })],
        'C'
      )
      expect(
        manager.commandsContextProvider.value?.map((c) => c.command)
      ).toEqual(['b'])
    })

    it("shows an instance's bucket for its post-reload session", async () => {
      const { manager, socket } = await boot()
      tagged(socket!, 'metadata', { sessionId: 'A', instanceName: 'a' }, 'A')
      tagged(socket!, 'metadata', { sessionId: 'B', instanceName: 'b' }, 'B')
      tagged(
        socket!,
        'commands',
        [command({ command: 'a', timestamp: 1 })],
        'A'
      )
      tagged(
        socket!,
        'commands',
        [command({ command: 'b', timestamp: 1 })],
        'B'
      )
      tagged(socket!, 'metadata', { sessionId: 'A2', instanceName: 'a' }, 'A')
      manager.setSelectedSession('A2')
      expect(
        manager.commandsContextProvider.value?.map((c) => c.command)
      ).toEqual(['a'])
    })

    it('swaps every published stream when the selection changes', async () => {
      const { manager, socket } = await boot()
      for (const [id, name] of [
        ['A', 'a'],
        ['B', 'b']
      ]) {
        tagged(
          socket!,
          'commands',
          [command({ command: name, timestamp: 1 })],
          id
        )
        tagged(socket!, 'mutations', [{ type: name, timestamp: 1 }], id)
        tagged(socket!, 'consoleLogs', [{ type: 'log', args: [name] }], id)
        tagged(
          socket!,
          'networkRequests',
          [{ id: name, url: 'https://x/' + name }],
          id
        )
      }
      manager.setSelectedSession('A')
      expect(manager.commandsContextProvider.value?.[0].command).toBe('a')
      expect(manager.mutationsContextProvider.value).toHaveLength(1)
      expect(manager.consoleLogsContextProvider.value?.[0].args).toEqual(['a'])
      expect(manager.networkRequestsContextProvider.value?.[0].id).toBe('a')

      manager.setSelectedSession('B')
      expect(manager.commandsContextProvider.value?.[0].command).toBe('b')
      expect(manager.networkRequestsContextProvider.value?.[0].id).toBe('b')
    })

    it('replaces a command inside its own session only', async () => {
      const { manager, socket } = await boot()
      tagged(
        socket!,
        'commands',
        [command({ command: 'a', timestamp: 1 })],
        'A'
      )
      tagged(
        socket!,
        'commands',
        [command({ command: 'b', timestamp: 1 })],
        'B'
      )
      tagged(
        socket!,
        WS_SCOPE.replaceCommand,
        { oldTimestamp: 1, command: command({ command: 'a2', timestamp: 1 }) },
        'A'
      )
      manager.setSelectedSession('A')
      expect(manager.commandsContextProvider.value?.[0].command).toBe('a2')
      manager.setSelectedSession('B')
      expect(manager.commandsContextProvider.value?.[0].command).toBe('b')
    })

    it('follows a selected instance across a cold rerun', async () => {
      const { manager, socket, deliver } = await boot()
      tagged(socket!, 'metadata', { sessionId: 'A', instanceName: 'a' }, 'A')
      tagged(socket!, 'metadata', { sessionId: 'B', instanceName: 'b' }, 'B')
      tagged(socket!, 'commands', [command({ command: 'a' })], 'A')
      tagged(socket!, 'commands', [command({ command: 'b' })], 'B')
      manager.setSelectedSession('A')
      deliver(WS_SCOPE.clearExecutionData, { runStart: true })
      tagged(socket!, 'metadata', { sessionId: 'A2', instanceName: 'a' }, 'A2')
      tagged(socket!, 'commands', [command({ command: 'a2' })], 'A2')

      expect(manager.shownSessionContextProvider.value).toBe('A2')
      expect(
        manager.commandsContextProvider.value?.map((c) => c.command)
      ).toEqual(['a2'])
    })

    it('shows an empty stream for a selected instance with no frames yet', async () => {
      const { manager, socket } = await boot()
      tagged(socket!, 'metadata', { sessionId: 'A', instanceName: 'a' }, 'A')
      tagged(socket!, 'metadata', { sessionId: 'B', instanceName: 'b' }, 'B')
      tagged(socket!, 'commands', [command({ command: 'a' })], 'A')
      manager.setSelectedSession('B')

      expect(manager.commandsContextProvider.value).toEqual([])
    })

    it('keeps the untagged stream when the selected session has no frames', async () => {
      const { manager, socket, deliver } = await boot()
      tagged(socket!, 'metadata', { sessionId: 'A' }, 'A')
      deliver('commands', [command({ command: 'untagged' })])
      manager.setSelectedSession('A')

      expect(
        manager.commandsContextProvider.value?.map((c) => c.command)
      ).toEqual(['untagged'])
    })

    it('publishes the metadata of the selected session', async () => {
      const { manager, socket } = await boot()
      tagged(socket!, 'metadata', { sessionId: 'A', testEnv: 'chrome' }, 'A')
      tagged(socket!, 'metadata', { sessionId: 'B', testEnv: 'firefox' }, 'B')
      expect(manager.metadataContextProvider.value?.testEnv).toBe('firefox')

      manager.setSelectedSession('A')
      expect(manager.metadataContextProvider.value?.testEnv).toBe('chrome')

      tagged(socket!, 'metadata', { sessionId: 'B', url: LOGIN_URL }, 'B')
      expect(manager.metadataContextProvider.value?.testEnv).toBe('chrome')
    })

    it('leaves a single session metadata as the last message', async () => {
      const { manager, socket } = await boot()
      tagged(socket!, 'metadata', { sessionId: 'A', testEnv: 'chrome' }, 'A')
      tagged(socket!, 'metadata', { sessionId: 'A', url: LOGIN_URL }, 'A')
      manager.setSelectedSession('A')

      expect(manager.metadataContextProvider.value).toMatchObject({
        testEnv: 'chrome',
        url: LOGIN_URL
      })
    })

    it('clears every session on a run reset', async () => {
      const { manager, socket, deliver } = await boot()
      tagged(
        socket!,
        'commands',
        [command({ command: 'a', timestamp: 1 })],
        'A'
      )
      tagged(
        socket!,
        'commands',
        [command({ command: 'b', timestamp: 1 })],
        'B'
      )
      deliver(WS_SCOPE.clearExecutionData, { runStart: true })
      manager.setSelectedSession('A')
      expect(manager.commandsContextProvider.value).toEqual([])
      manager.setSelectedSession('B')
      expect(manager.commandsContextProvider.value).toEqual([])
    })
  })

  describe('the suite tree', () => {
    it('publishes one entry per root suite, keyed by uid', async () => {
      const { manager, deliver } = await boot()

      deliver(
        'suites',
        suitesFrame(suite('login-suite'), suite('checkout-suite'))
      )

      expect(publishedUids(manager)).toEqual(['login-suite', 'checkout-suite'])
    })

    it('folds repeated frames for one suite into a single entry', async () => {
      const { manager, deliver } = await boot()

      deliver(
        'suites',
        suitesFrame(suite('login-suite', { tests: [test('t-1')] }))
      )
      deliver(
        'suites',
        suitesFrame(
          suite('login-suite', {
            tests: [test('t-1'), test('t-2')],
            end: new Date(RUN_START + 4000)
          })
        )
      )

      expect(publishedUids(manager)).toEqual(['login-suite'])
      expect(
        publishedSuites(manager)[0].tests?.map((entry) => entry.uid)
      ).toEqual(['t-1', 't-2'])
    })

    it('dedups a test that is resent inside its suite', async () => {
      const { manager, deliver } = await boot()

      deliver(
        'suites',
        suitesFrame(
          suite('login-suite', { tests: [test('t-1', { state: 'running' })] })
        )
      )
      deliver(
        'suites',
        suitesFrame(
          suite('login-suite', { tests: [test('t-1', { state: 'failed' })] })
        )
      )

      const tests = publishedSuites(manager)[0].tests ?? []
      expect(tests).toHaveLength(1)
      expect(tests[0].state).toBe('failed')
    })

    it('accepts a suites frame sent as a single object', async () => {
      const { manager, deliver } = await boot()

      deliver('suites', { 'login-suite': suite('login-suite') })

      expect(publishedUids(manager)).toEqual(['login-suite'])
    })

    it('drops entries that carry no uid', async () => {
      const { manager, deliver } = await boot()

      deliver('suites', [{ ghost: { title: 'no uid' } }])

      expect(publishedSuites(manager)).toEqual([])
    })

    it('wipes execution data when a finished suite starts a new run', async () => {
      const { manager, deliver } = await boot()
      deliver(
        'suites',
        suitesFrame(suite('login-suite', { end: new Date(RUN_START + 10) }))
      )
      deliver('commands', [command()])

      deliver(
        'suites',
        suitesFrame(
          suite('login-suite', { start: new Date(RUN_START + 60_000) })
        )
      )

      expect(manager.commandsContextProvider.value).toEqual([])
      // The tree itself survives so the sidebar keeps its rows.
      expect(publishedUids(manager)).toEqual(['login-suite'])
    })

    it('keeps execution data while the same run continues', async () => {
      const { manager, deliver } = await boot()
      deliver('suites', suitesFrame(suite('login-suite')))
      deliver('commands', [command()])

      deliver(
        'suites',
        suitesFrame(
          suite('login-suite', { start: new Date(RUN_START + 60_000) })
        )
      )

      expect(manager.commandsContextProvider.value).toHaveLength(1)
    })
  })

  describe('baselines', () => {
    it('publishes a preserved attempt under its test uid', async () => {
      const { manager, deliver } = await boot()
      const preserved = attempt()

      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: preserved
      })

      expect(manager.baselineContextProvider.value?.get('login-test')).toEqual(
        preserved
      )
    })

    it('selects the preserved test so the comparison has a pair', async () => {
      const { manager, deliver } = await boot()

      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt()
      })

      expect(manager.selectedTestUidContextProvider.value).toBe('login-test')
    })

    it('keeps the selection when a rerun updates the same baseline', async () => {
      // A rerun ending records its outcome on the baseline; the user may have moved on to another test.
      const { manager, deliver } = await boot()
      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt()
      })
      manager.setSelectedTestUid('checkout-test')

      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt({
          rerunOutcomes: { live: { status: 'passed', finishedAt: RUN_START } }
        })
      })

      expect(manager.selectedTestUidContextProvider.value).toBe('checkout-test')
      expect(
        manager.baselineContextProvider.value?.get('login-test')?.rerunOutcomes
      ).toBeDefined()
    })

    it('selects the test again when its baseline is preserved anew', async () => {
      const { manager, deliver } = await boot()
      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt()
      })
      manager.setSelectedTestUid('checkout-test')

      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt({ capturedAt: RUN_START + 9000 })
      })

      expect(manager.selectedTestUidContextProvider.value).toBe('login-test')
    })

    it('keeps earlier baselines when another test is preserved', async () => {
      const { manager, deliver } = await boot()

      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt()
      })
      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'checkout-test',
        attempt: attempt({ testUid: 'checkout-test' })
      })

      expect([
        ...(manager.baselineContextProvider.value?.keys() ?? [])
      ]).toEqual(['login-test', 'checkout-test'])
    })

    it('publishes a fresh map rather than mutating the one consumers hold', async () => {
      // A context value that changes identity is what makes `subscribe: true`
      // consumers (the workbench's Compare tab) re-render.
      const { manager, deliver } = await boot()
      const before = manager.baselineContextProvider.value

      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt()
      })

      expect(manager.baselineContextProvider.value).not.toBe(before)
      expect(before?.size).toBe(0)
    })

    it('drops only the cleared test from the map', async () => {
      const { manager, deliver } = await boot()
      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt()
      })
      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'checkout-test',
        attempt: attempt({ testUid: 'checkout-test' })
      })

      deliver(BASELINE_WS_SCOPE.cleared, { testUid: 'login-test' })

      expect([
        ...(manager.baselineContextProvider.value?.keys() ?? [])
      ]).toEqual(['checkout-test'])
    })

    it('leaves the map alone when an unknown test is cleared', async () => {
      const { manager, deliver } = await boot()
      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt()
      })

      deliver(BASELINE_WS_SCOPE.cleared, { testUid: 'never-preserved' })

      expect([
        ...(manager.baselineContextProvider.value?.keys() ?? [])
      ]).toEqual(['login-test'])
    })

    it('publishes a fresh map on a clear too', async () => {
      const { manager, deliver } = await boot()
      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt()
      })
      const before = manager.baselineContextProvider.value

      deliver(BASELINE_WS_SCOPE.cleared, { testUid: 'login-test' })

      expect(manager.baselineContextProvider.value).not.toBe(before)
      expect(manager.baselineContextProvider.value?.size).toBe(0)
    })

    it('keeps the selection when the baseline is cleared', async () => {
      // The panel reads both; clearing the baseline is not a deselection.
      const { manager, deliver } = await boot()
      deliver(BASELINE_WS_SCOPE.saved, {
        testUid: 'login-test',
        attempt: attempt()
      })

      deliver(BASELINE_WS_SCOPE.cleared, { testUid: 'login-test' })

      expect(manager.selectedTestUidContextProvider.value).toBe('login-test')
    })

    it('publishes the test the sidebar selects', async () => {
      const { manager } = await boot()

      manager.setSelectedTestUid('checkout-test')

      expect(manager.selectedTestUidContextProvider.value).toBe('checkout-test')
    })
  })

  describe('rerun and stop control', () => {
    it('wipes execution data but keeps the suite tree on a rerun clear', async () => {
      const { manager, deliver } = await boot()
      deliver(
        'suites',
        suitesFrame(suite('login-suite', { tests: [test('t-1')] }))
      )
      deliver('commands', [command()])
      deliver('consoleLogs', [{ type: 'log', args: ['noise'] }])
      deliver('networkRequests', [request()])

      deliver(WS_SCOPE.clearExecutionData, { uid: 't-1', entryType: 'test' })

      expect(manager.commandsContextProvider.value).toEqual([])
      expect(manager.consoleLogsContextProvider.value).toEqual([])
      expect(manager.networkRequestsContextProvider.value).toEqual([])
      expect(publishedUids(manager)).toEqual(['login-suite'])
    })

    it('marks the rerun test as pending so its row spins', async () => {
      const { manager, deliver } = await boot()
      deliver(
        'suites',
        suitesFrame(suite('login-suite', { tests: [test('t-1')] }))
      )

      deliver(WS_SCOPE.clearExecutionData, { uid: 't-1', entryType: 'test' })

      const [first] = publishedSuites(manager)
      expect(first.tests?.[0].state).toBe('pending')
      expect(first.state).toBe('running')
    })

    it('marks the whole tree running for a rerun with no uid', async () => {
      const { manager, deliver } = await boot()
      deliver(
        'suites',
        suitesFrame(
          suite('login-suite', { state: 'passed', tests: [test('t-1')] }),
          suite('checkout-suite', { state: 'failed' })
        )
      )

      deliver(WS_SCOPE.clearExecutionData, {})

      expect(publishedSuites(manager).map((entry) => entry.state)).toEqual([
        'running',
        'running'
      ])
    })

    it('marks the whole tree running for the run-all sentinel uid', async () => {
      const { manager, deliver } = await boot()
      deliver(
        'suites',
        suitesFrame(
          suite('login-suite', { state: 'passed', tests: [test('t-1')] }),
          suite('checkout-suite', { state: 'failed' })
        )
      )

      deliver(WS_SCOPE.clearExecutionData, {
        uid: RUN_ALL_UID,
        entryType: 'suite'
      })

      expect(publishedSuites(manager).map((entry) => entry.state)).toEqual([
        'running',
        'running'
      ])
      // The sentinel is not a suite uid — it must not be latched as the active
      // rerun suite, or every child clear would be skipped as its descendant.
      expect(rerunState.activeRerunSuiteUid).toBeUndefined()
    })

    it('empties the tree when the backend asks for it', async () => {
      const { manager, deliver } = await boot()
      deliver('suites', suitesFrame(suite('login-suite')))

      deliver(WS_SCOPE.clearExecutionData, { clearSuiteTree: true })

      expect(manager.suitesContextProvider.value).toEqual([])
    })

    it('wipes execution data on every run start, not just the first', async () => {
      // The second rerun of a session used to keep the first one's rows: a
      // suite rerun latches its uid to recognise Nightwatch's mid-run child
      // clears, and the latch outlived the run — so the next run start, at a
      // different scope, was misread as a child clear and skipped its wipe.
      const { manager, deliver } = await boot()
      deliver('suites', suitesFrame(suite('login-suite')))

      deliver(WS_SCOPE.clearExecutionData, {
        uid: 'login-suite',
        entryType: 'suite',
        runStart: true
      })
      deliver('commands', [command()])
      deliver('consoleLogs', [{ type: 'log', args: ['from the first rerun'] }])
      deliver('networkRequests', [request()])

      // A second run at a DIFFERENT scope — the file, or Tests.
      deliver(WS_SCOPE.clearExecutionData, {
        uid: RUN_ALL_UID,
        entryType: 'suite',
        runStart: true
      })

      expect(manager.commandsContextProvider.value).toEqual([])
      expect(manager.consoleLogsContextProvider.value).toEqual([])
      expect(manager.networkRequestsContextProvider.value).toEqual([])
    })

    it('still spares a sibling when one entry resets mid-run', async () => {
      // Nightwatch re-emits a cucumber scenario suite while the run is in
      // flight, and only that scenario's data may go. That clear carries no
      // `runStart`, which is what distinguishes it.
      const { manager, deliver } = await boot()
      deliver('suites', suitesFrame(suite('feature')))
      deliver(WS_SCOPE.clearExecutionData, {
        uid: 'feature',
        entryType: 'suite',
        runStart: true
      })
      deliver('commands', [command()])

      deliver(WS_SCOPE.clearExecutionData, {
        uid: 'feature/scenario-2',
        entryType: 'suite'
      })

      expect(manager.commandsContextProvider.value).toHaveLength(1)
    })

    it('fails the tests still in flight when the run is stopped', async () => {
      const { manager, deliver } = await boot()
      deliver(
        'suites',
        suitesFrame(
          suite('login-suite', {
            state: 'running',
            tests: [test('t-1', { state: 'running', end: undefined })]
          })
        )
      )

      deliver(WS_SCOPE.testStopped, { stopped: true })

      const [first] = publishedSuites(manager)
      expect(first.tests?.[0].state).toBe('failed')
      expect(first.tests?.[0].end).toBeDefined()
      expect(first.state).toBe('failed')
      expect(first.tests?.[0].error?.message).toBe('Test execution stopped')
    })

    it('ends a run that exited before reporting, naming why', async () => {
      const { manager, deliver } = await boot()
      deliver(
        'suites',
        suitesFrame(
          suite('login-suite', {
            state: 'running',
            tests: [test('t-1', { state: 'pending', end: undefined })]
          })
        )
      )

      const reason = 'Run exited before reporting (exit code 1)'
      deliver(WS_SCOPE.testStopped, {
        stopped: true,
        timestamp: RUN_START,
        reason
      })

      const [first] = publishedSuites(manager)
      expect(first.tests?.[0].state).toBe('failed')
      expect(first.tests?.[0].error?.message).toBe(reason)
      expect(first.state).toBe('failed')
    })

    it('keeps the reason when a suite rerun exits before reporting', async () => {
      const { manager, deliver } = await boot()
      deliver(
        'suites',
        suitesFrame(
          suite('login-suite', {
            state: 'passed',
            tests: [test('t-1', { state: 'passed' })]
          })
        )
      )
      deliver(WS_SCOPE.clearExecutionData, {
        uid: 'login-suite',
        entryType: 'suite',
        runStart: true
      })

      const reason = 'Run exited before reporting (exit code 1)'
      deliver(WS_SCOPE.testStopped, {
        stopped: true,
        timestamp: RUN_START,
        reason
      })

      const [first] = publishedSuites(manager)
      expect(first.tests).toEqual([])
      expect(first.state).toBe('failed')
      expect(first.error?.message).toBe(reason)
    })
  })

  describe('screencast handoff', () => {
    it('re-announces a ready screencast to the player as a window event', async () => {
      const { deliver } = await boot()
      const seen: unknown[] = []
      const listener = (event: Event) =>
        seen.push((event as CustomEvent).detail)
      window.addEventListener('screencast-ready', listener)

      deliver('screencast', {
        sessionId: SESSION,
        startTime: RUN_START,
        duration: 4000
      })
      window.removeEventListener('screencast-ready', listener)

      expect(seen).toEqual([
        { sessionId: SESSION, startTime: RUN_START, duration: 4000 }
      ])
    })
  })

  describe('malformed traffic', () => {
    it('warns and keeps its state when a frame is not JSON', async () => {
      const { manager, socket, deliver } = await boot()
      deliver('commands', [command()])

      socket?.deliverRaw('<html>gateway error</html>')

      expect(manager.commandsContextProvider.value).toHaveLength(1)
      expect(warnings.join('\n')).toContain('socket message')
    })

    it('ignores a frame with no payload', async () => {
      const { manager, deliver } = await boot()

      deliver('commands', null)

      expect(manager.commandsContextProvider.value).toEqual([])
      expect(warnings).toEqual([])
    })

    it('ignores a scope it does not handle', async () => {
      const { host, manager, deliver } = await boot()

      deliver('config' as WsMessageScope, { configFile: 'wdio.conf.ts' })

      expect(manager.commandsContextProvider.value).toEqual([])
      expect(host.updateRequests).toBeGreaterThan(0)
    })
  })

  describe('loading a trace file', () => {
    it('publishes every panel’s data out of the trace', async () => {
      const { manager } = await boot()
      const trace = traceLog()

      manager.loadTraceFile(trace)

      expect(manager.commandsContextProvider.value).toEqual(trace.commands)
      expect(manager.logsContextProvider.value).toEqual(trace.logs)
      expect(manager.networkRequestsContextProvider.value).toEqual(
        trace.networkRequests
      )
      expect(manager.sourcesContextProvider.value).toEqual(trace.sources)
      expect(publishedUids(manager)).toEqual(['login-suite'])
    })

    it('caches the trace so a socket failure can replay it', async () => {
      const { manager } = await boot()

      manager.loadTraceFile(traceLog())

      expect(
        JSON.parse(localStorage.getItem(CACHE_ID) ?? 'null')
      ).toMatchObject({
        logs: ['run finished']
      })
    })

    it('still publishes a trace too large to cache', async () => {
      const { manager } = await boot()
      // A real quota rejection: the store is the only thing that can refuse.
      const setItem = vi
        .spyOn(window.localStorage, 'setItem')
        .mockImplementation(() => {
          throw new Error('QuotaExceededError')
        })

      manager.loadTraceFile(traceLog())
      setItem.mockRestore()

      expect(manager.commandsContextProvider.value).toHaveLength(1)
      expect(warnings.join('\n')).toContain('Trace too large')
    })

    it('keys the trace’s metadata by its session', async () => {
      const { manager } = await boot()

      manager.loadTraceFile(traceLog())

      expect(
        Object.keys(manager.metadataBySessionContextProvider.value ?? {})
      ).toEqual([SESSION])
    })

    it('publishes no session map for a trace without a session id', async () => {
      const { manager } = await boot()

      manager.loadTraceFile(
        traceLog({ metadata: { type: TraceType.Testrunner } })
      )

      expect(manager.metadataBySessionContextProvider.value).toEqual({})
    })

    it('attributes a later session-less metadata frame to the trace’s session', async () => {
      const { manager, deliver } = await boot()
      manager.loadTraceFile(traceLog())

      deliver('metadata', { url: LOGIN_URL })

      expect(
        Object.keys(manager.metadataBySessionContextProvider.value ?? {})
      ).toEqual([SESSION])
    })
  })
})
