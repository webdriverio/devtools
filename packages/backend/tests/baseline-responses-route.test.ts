import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { WebSocket } from 'ws'
import {
  BASELINE_WS_SCOPE,
  NOTHING_TO_REPLAY,
  baselineResponsesPath,
  WS_PATHS,
  WS_SCOPE,
  type BaselineResponsesResponse,
  type BaselineSavedWsPayload
} from '@wdio/devtools-shared'

import { start } from '../src/index.js'
import { baselineStore } from '../src/baselineStore.js'
import { testRunner } from '../src/runner.js'
import * as utils from '../src/utils.js'

vi.mock('../src/utils.js', () => ({
  getDevtoolsApp: vi.fn(),
  getCollectorSource: vi.fn()
}))

const UID = 'spec.ts::replays a race'
const T0 = 1_800_000_000_000

let server: FastifyInstance | undefined
let base = ''
let port = 0

beforeEach(async () => {
  baselineStore.resetActiveRun()
  baselineStore.clearAll()
  vi.mocked(utils.getDevtoolsApp).mockResolvedValue(os.tmpdir())
  vi.mocked(utils.getCollectorSource).mockResolvedValue('// collector')
  const started = await start({ port: 0 })
  server = started.server
  port = started.port
  base = `http://localhost:${port}`
})

afterEach(async () => {
  await server?.close()
  server = undefined
  vi.restoreAllMocks()
})

function preserveRun(): void {
  baselineStore.recordEvent('suites', [
    {
      [UID]: {
        uid: UID,
        title: 'spec',
        file: '/spec.ts',
        start: T0,
        end: T0 + 1000,
        tests: [],
        suites: []
      }
    }
  ])
  baselineStore.recordEvent('commands', [
    { command: 'click', args: [], timestamp: T0 + 500, testUid: UID }
  ])
  baselineStore.recordEvent('networkRequests', [
    {
      id: 'b1',
      url: 'https://site.test/api/user',
      method: 'GET',
      type: 'fetch',
      status: 200,
      timestamp: T0 + 10,
      startTime: T0 + 10,
      endTime: T0 + 60,
      wallTime: T0 + 10,
      responseHeaders: { 'content-type': 'application/json' },
      responseBody: '{"name":"Ada"}'
    }
  ])
  expect(baselineStore.preserve(UID, 'suite')).toBeDefined()
}

describe('GET BASELINE_API.responses', () => {
  it('serves the preserved run’s recorded responses', async () => {
    preserveRun()
    const res = await fetch(`${base}${baselineResponsesPath(UID)}`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as BaselineResponsesResponse
    expect(body).toEqual({
      testUid: UID,
      responses: [
        {
          method: 'GET',
          url: 'https://site.test/api/user',
          occurrence: 0,
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: '{"name":"Ada"}'
        }
      ],
      requests: [{ method: 'GET', url: 'https://site.test/api/user' }]
    })
  })

  it('serves the order to replay in when the run recorded one', async () => {
    baselineStore.recordEvent('orderEvents', [
      {
        doc: T0,
        seq: 1,
        t: 40,
        kind: 'answer',
        method: 'GET',
        url: 'https://site.test/api/user',
        call: 0
      }
    ])
    baselineStore.recordEvent('commands', [
      {
        command: 'getText',
        args: [],
        timestamp: T0 + 700,
        startTime: T0 + 600,
        testUid: UID,
        pageSeq: { doc: T0, seq: 1 }
      }
    ])
    preserveRun()
    const res = await fetch(`${base}${baselineResponsesPath(UID)}`)
    const body = (await res.json()) as BaselineResponsesResponse
    expect(body.order).toEqual({
      events: [
        {
          doc: T0,
          seq: 1,
          t: 40,
          kind: 'answer',
          method: 'GET',
          url: 'https://site.test/api/user',
          call: 0
        }
      ],
      // Each command names its test, so a preserved suite's report covers each test's own.
      commands: [
        { command: 'getText', pageSeq: { doc: T0, seq: 1 }, test: UID }
      ]
    })
  })

  it('answers 404 for a test with no preserved run', async () => {
    const res = await fetch(`${base}${baselineResponsesPath('unknown')}`)
    expect(res.status).toBe(404)
  })
})

function recordRun(networkRequests: Record<string, unknown>[]): void {
  baselineStore.recordEvent('suites', [
    {
      [UID]: {
        uid: UID,
        title: 'spec',
        file: '/spec.ts',
        start: T0,
        end: T0 + 1000,
        tests: [],
        suites: []
      }
    }
  ])
  baselineStore.recordEvent('commands', [
    { command: 'click', args: [], timestamp: T0 + 500, testUid: UID }
  ])
  baselineStore.recordEvent('networkRequests', networkRequests)
  expect(baselineStore.preserve(UID, 'suite')).toBeDefined()
}

// A form submit answered 303: a driver row with no body to serve.
const FORM_SUBMIT = {
  id: 'b1',
  url: 'https://site.test/authenticate',
  method: 'POST',
  type: 'document',
  status: 303,
  timestamp: T0 + 10,
  startTime: T0 + 10,
  wallTime: T0 + 10
}

// A page load whose HTML was read, which a ChromeDriver rerun never holds.
const PAGE_LOAD = {
  id: 'b2',
  url: 'https://site.test/login',
  method: 'GET',
  type: 'document',
  status: 200,
  timestamp: T0 + 20,
  startTime: T0 + 20,
  wallTime: T0 + 20,
  navigation: 'nav-1',
  responseHeaders: { 'content-type': 'text/html' },
  responseBody: '<h1>Login</h1>'
}

describe('POST /api/tests/run with replayFrom', () => {
  const run = (body: Record<string, unknown>) =>
    fetch(`${base}/api/tests/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uid: UID, entryType: 'suite', ...body })
    })

  it('refuses a replay with no preserved run, before telling the dashboard a run starts', async () => {
    const spawn = vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    const dashboard = new WebSocket(`ws://localhost:${port}${WS_PATHS.client}`)
    const scopes: string[] = []
    dashboard.on('message', (raw) => scopes.push(JSON.parse(String(raw)).scope))
    await new Promise((resolve) => dashboard.once('open', resolve))
    const res = await run({ replayFrom: UID })
    await new Promise((resolve) => setTimeout(resolve, 50))
    dashboard.close()
    expect(res.status).toBe(409)
    expect(spawn).not.toHaveBeenCalled()
    expect(scopes).not.toContain(WS_SCOPE.clearExecutionData)
  })

  it('refuses a replay of a run that recorded nothing to serve, before telling the dashboard a run starts', async () => {
    recordRun([FORM_SUBMIT])
    const spawn = vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    const res = await run({ replayFrom: UID, preserveBaseline: true })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: NOTHING_TO_REPLAY })
    expect(spawn).not.toHaveBeenCalled()
    expect(baselineStore.get(UID)).toBeDefined()
  })

  it("counts a page load only where the browser's rerun can hold it", async () => {
    vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    recordRun([PAGE_LOAD])
    baselineStore.recordEvent('metadata', {
      capabilities: { browserName: 'chrome' }
    })
    expect((await run({ replayFrom: UID })).status).toBe(422)
    baselineStore.recordEvent('metadata', {
      capabilities: { browserName: 'firefox' }
    })
    expect((await run({ replayFrom: UID })).status).toBe(200)
  })

  it('judges a page load by the browser the preserved test ran on, not the session that came after it', async () => {
    vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    baselineStore.recordEvent('metadata', {
      capabilities: { browserName: 'firefox' }
    })
    recordRun([PAGE_LOAD])
    baselineStore.recordEvent('metadata', {
      capabilities: { browserName: 'chrome' }
    })
    expect(baselineStore.get(UID)?.browserName).toBe('firefox')
    expect((await run({ replayFrom: UID })).status).toBe(200)
  })

  it('refuses a page-load-only replay of a test that ran in Chrome, whatever session came after it', async () => {
    vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    baselineStore.recordEvent('metadata', {
      capabilities: { browserName: 'chrome' }
    })
    recordRun([PAGE_LOAD])
    baselineStore.recordEvent('metadata', {
      capabilities: { browserName: 'firefox' }
    })
    expect((await run({ replayFrom: UID })).status).toBe(422)
  })

  it('keeps the preserved run it replays and hands its uid to the rerun', async () => {
    preserveRun()
    const spawn = vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    const res = await run({ replayFrom: UID })
    expect(res.status).toBe(200)
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({ replayFrom: UID })
    )
    expect(baselineStore.get(UID)).toBeDefined()
  })

  it('marks the preserved run as launched to replay and tells every dashboard, so Compare highlights Replay network', async () => {
    preserveRun()
    vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    const dashboard = new WebSocket(`ws://localhost:${port}${WS_PATHS.client}`)
    // A dashboard that connects is sent the preserved runs first; the replay re-sends this one marked.
    const marked = new Promise<BaselineSavedWsPayload>((resolve) =>
      dashboard.on('message', (raw) => {
        const message = JSON.parse(String(raw))
        if (
          message.scope === BASELINE_WS_SCOPE.saved &&
          message.data.attempt.networkReplayed
        ) {
          resolve(message.data)
        }
      })
    )
    await new Promise((resolve) => dashboard.once('open', resolve))
    await run({ replayFrom: UID })
    const payload = await marked
    dashboard.close()
    expect(baselineStore.get(UID)?.networkReplayed).toBe(true)
    expect(payload.testUid).toBe(UID)
  })

  it('leaves the preserved run unmarked when the replayed rerun fails to start', async () => {
    preserveRun()
    vi.spyOn(testRunner, 'run').mockRejectedValue(new Error('no command'))
    const res = await run({ replayFrom: UID })
    expect(res.status).toBe(500)
    expect(baselineStore.get(UID)?.networkReplayed).toBeUndefined()
  })

  it("marks every rerun kind, a fresh baseline's first live rerun included, so Compare and Preserve & Rerun read the latest", async () => {
    preserveRun()
    vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    await run({ preserveBaseline: true })
    expect(baselineStore.get(UID)?.networkReplayed).toBe(false)
    await run({ replayFrom: UID, preserveBaseline: true })
    expect(baselineStore.get(UID)?.networkReplayed).toBe(true)
    await run({ preserveBaseline: true })
    expect(baselineStore.get(UID)?.networkReplayed).toBe(false)
  })
})
