/**
 * The contract a coding agent reads a live run through: status, the run (or
 * one test, or its preserved run) as a trace zip, and a rerun. Exercised over
 * real HTTP against a started backend, and with a worker socket open, since
 * the point of plain HTTP is that an agent never wakes or ends the adapter.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { WebSocket } from 'ws'
import {
  BASELINE_API,
  LIVE_API,
  NOTHING_TO_REPLAY,
  NOTHING_TO_REPLAY_STATUS,
  WS_PATHS,
  type LiveRerunRequest,
  type LiveRunStatus,
  type RunnerRequestBody
} from '@wdio/devtools-shared'
import {
  bytesZipSource,
  openTraceArchive,
  readTracePayload
} from '@wdio/devtools-trace/trace-reader'

import { start } from '../src/index.js'
import { liveRerun, liveTraceBytes } from '../src/live-actions.js'
import { baselineStore } from '../src/baselineStore.js'
import { testRunner } from '../src/runner.js'
import * as utils from '../src/utils.js'

vi.mock('../src/utils.js', () => ({
  getDevtoolsApp: vi.fn(),
  getCollectorSource: vi.fn()
}))

const T0 = 1_800_000_000_000
const FAILED = 'spec.ts::logs in'
const PASSED = 'spec.ts::opens the page'

let server: FastifyInstance | undefined
let base = ''
let home = ''

beforeEach(async () => {
  // A run with MCP on records itself in the home folder.
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-home-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  baselineStore.resetActiveRun()
  baselineStore.clearAll()
  vi.mocked(utils.getDevtoolsApp).mockResolvedValue(os.tmpdir())
  vi.mocked(utils.getCollectorSource).mockResolvedValue('// collector')
  const started = await start({ port: 0, mcp: true })
  server = started.server
  base = `http://localhost:${started.port}`
})

afterEach(async () => {
  await server?.close()
  server = undefined
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

function test(uid: string, title: string, start: number, state: string) {
  return {
    uid,
    title,
    fullTitle: `spec ${title}`,
    file: '/project/spec.ts',
    start,
    end: start + 1000,
    state,
    ...(state === 'failed' ? { error: { message: 'expected 2 to be 3' } } : {})
  }
}

function recordRun(): void {
  baselineStore.recordEvent('metadata', {
    sessionId: 'session-1',
    options: { framework: 'mocha' }
  })
  baselineStore.recordEvent('suites', [
    {
      'spec.ts': {
        uid: 'spec.ts',
        title: 'spec',
        file: '/project/spec.ts',
        start: T0,
        end: T0 + 2000,
        tests: [
          test(PASSED, 'opens the page', T0, 'passed'),
          test(FAILED, 'logs in', T0 + 1000, 'failed')
        ],
        suites: []
      }
    }
  ])
  baselineStore.recordEvent('commands', [
    {
      command: 'url',
      args: ['https://site.test'],
      timestamp: T0 + 100,
      testUid: PASSED
    },
    {
      command: 'click',
      args: ['#login'],
      timestamp: T0 + 1200,
      testUid: FAILED
    }
  ])
  baselineStore.recordEvent('consoleLogs', [
    {
      type: 'error',
      args: ['login failed'],
      timestamp: T0 + 1300,
      source: 'browser'
    }
  ])
}

async function commandsIn(query: {
  uid?: string
  baseline?: boolean
}): Promise<string[]> {
  const outcome = await liveTraceBytes(query, baselineStore)
  expect(outcome.code).toBe(200)
  const bytes = new Uint8Array(outcome.body as Buffer)
  const payload = await readTracePayload(
    await openTraceArchive(bytesZipSource(bytes))
  )
  return payload.trace.commands.map((c) => c.command)
}

function rerun(body: Partial<LiveRerunRequest>) {
  return liveRerun(server!, body, baselineStore)
}

describe('live status', () => {
  it('refuses a web page', async () => {
    const response = await fetch(`${base}${LIVE_API.status}`, {
      headers: { origin: 'https://evil.test' }
    })
    expect(response.status).toBe(403)
  })

  it('is not served by a run without MCP on', async () => {
    await server?.close()
    const plain = await start({ port: 0 })
    server = plain.server
    const response = await fetch(
      `http://localhost:${plain.port}${LIVE_API.status}`
    )
    expect(response.status).toBe(404)
  })

  it('lists each test with its state, failed first, and counts them', async () => {
    recordRun()
    const status = (await (
      await fetch(`${base}${LIVE_API.status}`)
    ).json()) as LiveRunStatus
    expect(status.workerConnected).toBe(false)
    expect(status.counts).toMatchObject({ passed: 1, failed: 1, running: 0 })
    expect(status.tests.map((t) => [t.uid, t.state, t.error])).toEqual([
      [FAILED, 'failed', 'expected 2 to be 3'],
      [PASSED, 'passed', undefined]
    ])
    expect(status.tests[0]).toMatchObject({
      title: 'spec logs in',
      file: '/project/spec.ts',
      preserved: false
    })
  })
})

describe('the live trace an agent opens', () => {
  it('serves the run so far as a trace zip the reader opens', async () => {
    recordRun()
    expect(await commandsIn({})).toEqual(['url', 'click'])
  })

  it('narrows the zip to one test', async () => {
    recordRun()
    expect(await commandsIn({ uid: FAILED })).toEqual(['click'])
  })

  it('serves a preserved run once one exists', async () => {
    recordRun()
    const preserved = { uid: FAILED, baseline: true }
    expect((await liveTraceBytes(preserved, baselineStore)).code).toBe(404)
    await fetch(`${base}${BASELINE_API.preserve}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ testUid: FAILED, scope: 'test' })
    })
    expect(await commandsIn(preserved)).toEqual(['click'])
    const status = (await (
      await fetch(`${base}${LIVE_API.status}`)
    ).json()) as LiveRunStatus
    expect(status.tests.find((t) => t.uid === FAILED)?.preserved).toBe(true)
  })

  it('says why when there is nothing to serve', async () => {
    expect((await liveTraceBytes({}, baselineStore)).code).toBe(404)
    recordRun()
    expect(await liveTraceBytes({ uid: 'nope' }, baselineStore)).toEqual({
      code: 404,
      body: { error: 'No finished test with this uid' }
    })
  })
})

describe('a rerun an agent asks for', () => {
  it('reruns a test with the request the dashboard would send', async () => {
    recordRun()
    const run = vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    expect((await rerun({ testUid: FAILED })).code).toBe(200)
    const sent = run.mock.calls[0][0] as RunnerRequestBody
    expect(sent).toMatchObject({
      uid: FAILED,
      entryType: 'test',
      specFile: '/project/spec.ts',
      fullTitle: 'spec logs in',
      framework: 'mocha',
      preserveBaseline: false
    })
    expect(sent.replayFrom).toBeUndefined()
  })

  it('preserves the run first, and replays its network when asked', async () => {
    recordRun()
    baselineStore.recordEvent('networkRequests', [
      {
        id: 'r1',
        url: 'https://site.test/api/login',
        method: 'POST',
        type: 'fetch',
        status: 401,
        timestamp: T0 + 1250,
        startTime: T0 + 1250,
        endTime: T0 + 1260,
        wallTime: T0 + 1250,
        responseHeaders: { 'content-type': 'application/json' },
        responseBody: '{"error":"bad password"}'
      }
    ])
    const run = vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    const outcome = await rerun({
      testUid: FAILED,
      preserve: true,
      replayNetwork: true
    })
    expect(outcome.code).toBe(200)
    expect(baselineStore.get(FAILED)).toBeDefined()
    expect(run.mock.calls[0][0]).toMatchObject({
      preserveBaseline: true,
      replayFrom: FAILED
    })
  })

  it('refuses an unknown test, and a replay without a preserve', async () => {
    recordRun()
    const run = vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    expect((await rerun({ testUid: 'nope' })).code).toBe(404)
    expect((await rerun({ testUid: FAILED, replayNetwork: true })).code).toBe(
      400
    )
    expect(run).not.toHaveBeenCalled()
  })

  it('passes a replay with nothing to serve through, with its reason', async () => {
    recordRun()
    const run = vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    expect(
      await rerun({ testUid: FAILED, preserve: true, replayNetwork: true })
    ).toEqual({
      code: NOTHING_TO_REPLAY_STATUS,
      body: { error: NOTHING_TO_REPLAY }
    })
    expect(run).not.toHaveBeenCalled()
  })

  it('passes a runner refusal through', async () => {
    recordRun()
    vi.spyOn(testRunner, 'run').mockRejectedValue(new Error('no config'))
    expect(await rerun({ testUid: FAILED })).toEqual({
      code: 500,
      body: { error: 'no config' }
    })
  })
})

async function statusOf(uid: string) {
  const status = (await (
    await fetch(`${base}${LIVE_API.status}`)
  ).json()) as LiveRunStatus
  return {
    counts: status.counts,
    test: status.tests.find((each) => each.uid === uid)
  }
}

describe('a rerun that has not reported yet', () => {
  it('reads as pending without its old result, until its new attempt reports', async () => {
    recordRun()
    vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    await rerun({ testUid: FAILED, preserve: true })

    const waiting = await statusOf(FAILED)
    expect(waiting.counts).toMatchObject({ passed: 1, failed: 0, pending: 1 })
    expect(waiting.test).toMatchObject({ state: 'pending', preserved: true })
    expect(waiting.test).not.toHaveProperty('error')
    expect(waiting.test).not.toHaveProperty('end')
    // Compare would otherwise set the preserved run against itself.
    expect((await liveTraceBytes({ uid: FAILED }, baselineStore)).code).toBe(
      409
    )
    expect(await commandsIn({ uid: FAILED, baseline: true })).toEqual(['click'])

    baselineStore.recordEvent('suites', [
      {
        'spec.ts': {
          uid: 'spec.ts',
          title: 'spec',
          start: T0 + 9000,
          tests: [test(FAILED, 'logs in', T0 + 9000, 'passed')],
          suites: []
        }
      }
    ])
    expect((await statusOf(FAILED)).test?.state).toBe('passed')
  })

  it('shows the last result again when the rerun ends without running the test', async () => {
    recordRun()
    // Exits before any worker connects.
    await server!.inject({
      method: 'POST',
      url: '/api/tests/run',
      payload: {
        uid: FAILED,
        entryType: 'test',
        launchCommand: `"${process.execPath}" -e "process.exit(3)"`
      }
    })
    await vi.waitFor(async () =>
      expect((await statusOf(FAILED)).test?.state).toBe('failed')
    )
  })

  it('shows the last result again after Stop, and when the rerun cannot start', async () => {
    recordRun()
    const run = vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    await rerun({ testUid: FAILED })
    expect((await statusOf(FAILED)).test?.state).toBe('pending')
    await server!.inject({ method: 'POST', url: '/api/tests/stop' })
    expect((await statusOf(FAILED)).test?.state).toBe('failed')
    run.mockRejectedValue(new Error('no config'))
    await rerun({ testUid: FAILED })
    expect((await statusOf(FAILED)).test?.state).toBe('failed')
  })

  it("shows the last result again when a kept session's worker leaves without running the test", async () => {
    const parent = await openWorker()
    recordRun()
    vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    await rerun({ testUid: FAILED })
    vi.spyOn(testRunner, 'consumeRerunChildFlag').mockReturnValueOnce(true)
    const child = await openWorker()
    expect((await statusOf(FAILED)).test?.state).toBe('pending')
    child.close()
    await vi.waitFor(async () =>
      expect((await statusOf(FAILED)).test?.state).toBe('failed')
    )
    parent.close()
  })
})

async function openWorker(): Promise<WebSocket> {
  const worker = new WebSocket(
    `${base.replace('http', 'ws')}${WS_PATHS.worker}`
  )
  await new Promise<void>((resolve, reject) => {
    worker.once('open', () => resolve())
    worker.once('error', reject)
  })
  return worker
}

describe('live status while a rerun child comes and goes', () => {
  it('still says a test process is connected once the rerun child closes', async () => {
    vi.spyOn(testRunner, 'consumeRerunChildFlag')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true)
    const parent = await openWorker()
    const child = await openWorker()
    child.close()
    await new Promise((resolve) => child.once('close', resolve))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const status = (await (
      await fetch(`${base}${LIVE_API.status}`)
    ).json()) as LiveRunStatus
    expect(status.workerConnected).toBe(true)
    parent.close()
  })
})

describe('an agent reading the run', () => {
  it('neither wakes nor ends the adapter', async () => {
    const worker = new WebSocket(
      `${base.replace('http', 'ws')}${WS_PATHS.worker}`
    )
    const frames: string[] = []
    worker.on('message', (raw) => frames.push(String(raw)))
    await new Promise<void>((resolve, reject) => {
      worker.once('open', () => resolve())
      worker.once('error', reject)
    })
    recordRun()
    const status = (await (
      await fetch(`${base}${LIVE_API.status}`)
    ).json()) as LiveRunStatus
    expect(status.workerConnected).toBe(true)
    await liveTraceBytes({}, baselineStore)
    await new Promise((resolve) => setTimeout(resolve, 50))
    worker.close()
    expect(frames).toEqual([])
  })
})
