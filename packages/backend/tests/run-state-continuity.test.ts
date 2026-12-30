/**
 * The run-state seam. One test run opens a fresh worker socket per spec file,
 * so the backend has to tell "next spec of this run" apart from "a new run".
 * Reading a new spec as a new run empties the baseline accumulator mid-run and
 * Preserve & Rerun 409s for every spec except the last one that ran — a break
 * no unit test sees, because each side works correctly in isolation.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import type { FastifyInstance } from 'fastify'
import {
  BASELINE_API,
  TESTS_API,
  WORKER_WS_QUERY,
  WS_PATHS,
  type BaselinePreserveResponse
} from '@wdio/devtools-shared'
import { start } from '../src/index.js'
import { baselineStore } from '../src/baselineStore.js'
import { testRunner } from '../src/runner.js'
import * as utils from '../src/utils.js'

vi.mock('../src/utils.js', () => ({
  getDevtoolsApp: vi.fn(),
  getCollectorSource: vi.fn()
}))

const WAIT_TIMEOUT_MS = 2000

let server: FastifyInstance | undefined

async function boot(): Promise<{ server: FastifyInstance; port: number }> {
  vi.mocked(utils.getDevtoolsApp).mockResolvedValue(os.tmpdir())
  vi.mocked(utils.getCollectorSource).mockResolvedValue('// collector')
  const started = await start({ port: 0 })
  server = started.server
  return started
}

async function waitFor(predicate: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (predicate()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${what}`)
}

/** The run every worker in a test belongs to unless it says otherwise. */
const RUN_ID = 'run-under-test'

interface WorkerOptions {
  runId?: string | null
  reconnect?: boolean
  /** The dashboard rerun it belongs to; absent for an adapter too old to say. */
  rerun?: number
}

/** Open a worker socket the way `SessionCapturerBase` does. `runId: null`
 *  stands in for an adapter too old to send one. */
async function connectWorker(
  port: number,
  opts: WorkerOptions = {}
): Promise<WebSocket> {
  const runId = opts.runId === undefined ? RUN_ID : opts.runId
  const query = new URLSearchParams({
    ...(runId ? { [WORKER_WS_QUERY.runId]: runId } : {}),
    ...(opts.reconnect ? { [WORKER_WS_QUERY.reconnect]: '1' } : {}),
    ...(opts.rerun === undefined
      ? {}
      : { [WORKER_WS_QUERY.rerun]: String(opts.rerun) })
  })
  const socket = new WebSocket(
    `ws://localhost:${port}${WS_PATHS.worker}?${query}`
  )
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve())
    socket.once('error', reject)
  })
  return socket
}

async function closeWorker(socket: WebSocket): Promise<void> {
  await new Promise<void>((resolve) => {
    socket.once('close', () => resolve())
    socket.close()
  })
}

interface SpecReport {
  suiteUid: string
  testUid: string
  file: string
  start: number
  state?: 'passed' | 'failed'
}

/** One spec file's report: a suite holding a single test, plus the commands
 *  that ran inside that test's time window. */
function specEvents(spec: SpecReport) {
  const end = spec.start + 100
  const state = spec.state ?? 'passed'
  return {
    suites: [
      {
        [spec.suiteUid]: {
          uid: spec.suiteUid,
          title: `suite ${spec.file}`,
          file: spec.file,
          start: spec.start,
          end,
          state,
          tests: [
            {
              uid: spec.testUid,
              title: 'logs in',
              fullTitle: `suite ${spec.file} logs in`,
              start: spec.start,
              end,
              state
            }
          ],
          suites: []
        }
      }
    ],
    commands: [
      { timestamp: spec.start + 10, command: 'url', args: [spec.file] },
      { timestamp: spec.start + 20, command: 'click', args: ['#login'] }
    ]
  }
}

/** Stream a spec's events over `socket` and wait until the store has them.
 *  Waiting on the store rather than a timer also orders the assertions: the
 *  message handler is registered at the END of the connect handler, so data
 *  becoming visible proves the connect handler already ran. */
async function reportSpec(socket: WebSocket, spec: SpecReport): Promise<void> {
  const events = specEvents(spec)
  socket.send(JSON.stringify({ scope: 'suites', data: events.suites }))
  socket.send(JSON.stringify({ scope: 'commands', data: events.commands }))
  await waitFor(
    () => Boolean(baselineStore.snapshot(spec.testUid, 'test')),
    `the backend to record ${spec.file}`
  )
}

async function preserve(
  target: FastifyInstance,
  testUid: string
): Promise<{ statusCode: number; body: string }> {
  const res = await target.inject({
    method: 'POST',
    url: BASELINE_API.preserve,
    payload: { testUid, scope: 'test' }
  })
  return { statusCode: res.statusCode, body: res.body }
}

const FAILING_SPEC: SpecReport = {
  suiteUid: 'suite-login-fail',
  testUid: 'test-login-fail',
  file: '/login-fail.e2e.ts',
  start: 1000,
  state: 'failed'
}

const PASSING_SPEC: SpecReport = {
  suiteUid: 'suite-login',
  testUid: 'test-login',
  file: '/login.e2e.ts',
  start: 2000
}

describe('run state across worker connects', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    baselineStore.resetActiveRun()
  })

  afterEach(async () => {
    await server?.close()
    server = undefined
    baselineStore.resetActiveRun()
  })

  it('keeps an earlier spec preservable after the next spec opens its own worker socket', async () => {
    const { server: target, port } = await boot()

    const workerA = await connectWorker(port)
    await reportSpec(workerA, FAILING_SPEC)
    await closeWorker(workerA)

    // A second spec file means a second worker process, so a brand new socket
    // with no rerun flag and no reconnect marker — the case that regressed.
    const workerB = await connectWorker(port)
    await reportSpec(workerB, PASSING_SPEC)

    const res = await preserve(target, FAILING_SPEC.testUid)
    expect(res.statusCode).toBe(200)

    // The preserved window holds the first spec's commands only — a fix that
    // kept the data but merged both specs into one bucket would fail here.
    const { attempt } = JSON.parse(res.body) as BaselinePreserveResponse
    expect(attempt.commands.map((c) => c.command)).toEqual(['url', 'click'])
    expect(attempt.commands.map((c) => c.args?.[0])).toEqual([
      FAILING_SPEC.file,
      '#login'
    ])

    await closeWorker(workerB)
  })

  it('still preserves the spec whose worker is currently connected', async () => {
    const { server: target, port } = await boot()

    const workerA = await connectWorker(port)
    await reportSpec(workerA, FAILING_SPEC)
    await closeWorker(workerA)

    const workerB = await connectWorker(port)
    await reportSpec(workerB, PASSING_SPEC)

    const res = await preserve(target, PASSING_SPEC.testUid)
    expect(res.statusCode).toBe(200)

    await closeWorker(workerB)
  })

  it('keeps run state across a mid-run session-change reconnect', async () => {
    const { server: target, port } = await boot()

    const workerA = await connectWorker(port)
    await reportSpec(workerA, FAILING_SPEC)
    await closeWorker(workerA)

    const reconnected = await connectWorker(port, { reconnect: true })
    await reportSpec(reconnected, PASSING_SPEC)

    const res = await preserve(target, FAILING_SPEC.testUid)
    expect(res.statusCode).toBe(200)

    await closeWorker(reconnected)
  })

  it('drops a previous run when a new run connects', async () => {
    const { server: target, port } = await boot()

    const workerA = await connectWorker(port)
    await reportSpec(workerA, FAILING_SPEC)
    await closeWorker(workerA)

    const nextRun = await connectWorker(port, { runId: 'a-later-run' })
    await reportSpec(nextRun, PASSING_SPEC)

    const res = await preserve(target, FAILING_SPEC.testUid)
    expect(res.statusCode).toBe(409)

    await closeWorker(nextRun)
  })

  it('drops a previous run when the worker reports no run id', async () => {
    const { server: target, port } = await boot()

    const workerA = await connectWorker(port)
    await reportSpec(workerA, FAILING_SPEC)
    await closeWorker(workerA)

    const unidentified = await connectWorker(port, { runId: null })
    await reportSpec(unidentified, PASSING_SPEC)

    const res = await preserve(target, FAILING_SPEC.testUid)
    expect(res.statusCode).toBe(409)

    await closeWorker(unidentified)
  })

  it('announces no save of a file only an earlier run used', async () => {
    const { server: target, port } = await boot()
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'runs-'))
    )
    const [old, own] = ['old', 'own'].map((name) => {
      fs.mkdirSync(path.join(root, name))
      return path.join(root, name, 'login.e2e.ts')
    })
    const saved: string[] = []
    const dashboard = new WebSocket(`ws://localhost:${port}${WS_PATHS.client}`)
    dashboard.on('message', (message) => {
      const { scope, data } = JSON.parse(String(message))
      if (scope === 'fileSaved') {
        saved.push(data.file)
      }
    })
    const use = (worker: WebSocket, file: string) => {
      fs.writeFileSync(file, 'first')
      worker.send(
        JSON.stringify({ scope: 'sources', data: { [file]: 'first' } })
      )
    }
    // Written until it is seen: on macOS a watch begins some time after it was asked for.
    const save = (...files: string[]) =>
      vi.waitFor(
        () => {
          files.forEach((file) => fs.writeFileSync(file, String(Date.now())))
          expect(saved).toContain(files.at(-1))
        },
        { timeout: 4000, interval: 300 }
      )
    try {
      // Watching begins with the first rerun.
      vi.spyOn(testRunner, 'run').mockResolvedValue()
      await target.inject({
        method: 'POST',
        url: TESTS_API.run,
        payload: { uid: 'any', entryType: 'test' }
      })
      const first = await connectWorker(port, { runId: 'first' })
      use(first, old)
      await save(old)
      await closeWorker(first)

      const second = await connectWorker(port, { runId: 'second' })
      saved.length = 0
      use(second, own)
      await save(old, own)
      expect(saved).not.toContain(old)
      await closeWorker(second)
    } finally {
      dashboard.close()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it.each([
    ['says which rerun it is', true],
    ['is too old to say', false]
  ])(
    'keeps a rerun test’s data while its first worker still reports, when the rerun %s',
    async (_case, says) => {
      const { server: target, port } = await boot()
      const runId = `rerun beside its first worker, ${says}`
      const run = vi.spyOn(testRunner, 'run').mockResolvedValue()
      const awaited = vi.spyOn(testRunner, 'consumeRerunChildFlag')
      const seen: { scope: string }[] = []
      const first = await connectWorker(port, { runId, rerun: 0 })
      await reportSpec(first, FAILING_SPEC)
      const dashboard = new WebSocket(
        `ws://localhost:${port}${WS_PATHS.client}`
      )
      dashboard.on('message', (raw) => seen.push(JSON.parse(String(raw))))
      try {
        await target.inject({
          method: 'POST',
          url: TESTS_API.run,
          payload: { uid: FAILING_SPEC.testUid, entryType: 'test' }
        })
        awaited.mockReturnValueOnce(true)
        const rerun = await connectWorker(
          port,
          says ? { runId, rerun: testRunner.rerun } : { runId }
        )
        const again = specEvents({ ...FAILING_SPEC, start: 5000 })
        const old = specEvents(FAILING_SPEC)
        const send = (socket: WebSocket, scope: string, data: unknown) =>
          socket.send(JSON.stringify({ scope, data }))
        const tagged = (rows: typeof old.commands) =>
          rows.map((row) => ({ ...row, testUid: FAILING_SPEC.testUid }))
        send(rerun, 'suites', again.suites)
        send(rerun, 'commands', tagged(again.commands))
        await vi.waitFor(() =>
          expect(JSON.stringify(seen)).toContain('"timestamp":5020')
        )
        const before = seen.length
        send(first, 'suites', old.suites)
        send(first, 'commands', tagged(old.commands))
        send(first, 'consoleLogs', [])
        await vi.waitFor(() => expect(seen.length).toBeGreaterThan(before))
        send(rerun, 'suites', again.suites)
        send(rerun, 'consoleLogs', [])
        await vi.waitFor(() =>
          expect(
            seen.slice(before).filter((m) => m.scope === 'consoleLogs')
          ).toHaveLength(2)
        )

        const res = await preserve(target, FAILING_SPEC.testUid)
        const { attempt } = JSON.parse(res.body) as BaselinePreserveResponse
        expect(attempt.commands.map((c) => c.timestamp)).toEqual([5010, 5020])
        expect(attempt.test.start).toBe(5000)
        expect(
          seen.slice(before).filter((m) => m.scope === 'commands')
        ).toEqual([])

        // The rerun's next worker, and one of its own reopening, are no older.
        for (const reconnect of [false, true]) {
          const next = await connectWorker(port, {
            runId,
            reconnect,
            ...(says ? { rerun: testRunner.rerun } : {})
          })
          const start = reconnect ? 9000 : 7000
          send(next, 'suites', specEvents({ ...FAILING_SPEC, start }).suites)
          await vi.waitFor(() =>
            expect(
              baselineStore.activeRun().nodes.get(FAILING_SPEC.testUid)?.start
            ).toBe(start)
          )
          await closeWorker(next)
        }
        await closeWorker(first)
        await closeWorker(rerun)
      } finally {
        dashboard.close()
        run.mockRestore()
        awaited.mockRestore()
      }
    }
  )

  it('refuses a uid the run never reported', async () => {
    const { server: target, port } = await boot()

    const workerA = await connectWorker(port)
    await reportSpec(workerA, FAILING_SPEC)

    const res = await preserve(target, 'test-never-ran')
    expect(res.statusCode).toBe(409)

    await closeWorker(workerA)
  })
})

describe('closing the dashboard window', () => {
  afterEach(async () => {
    await server?.close()
    server = undefined
    baselineStore.resetActiveRun()
  })

  // Regression: pytest-xdist's workers took the place of the process that waits for the window, so it waited forever.
  it('tells the first process of a parallel run, whose workers have come and gone', async () => {
    const { port } = await boot()
    const controller = await connectWorker(port)
    const scopes: string[] = []
    controller.on('message', (data) =>
      scopes.push((JSON.parse(String(data)) as { scope: string }).scope)
    )
    const workers = [await connectWorker(port), await connectWorker(port)]
    const told: string[] = []
    workers.forEach((worker) =>
      worker.on('message', (data) => told.push(String(data)))
    )
    const dashboard = new WebSocket(`ws://localhost:${port}${WS_PATHS.client}`)
    await new Promise((resolve) => dashboard.once('open', resolve))
    await Promise.all(workers.map(closeWorker))
    dashboard.close()
    await waitFor(
      () => scopes.includes('clientDisconnected'),
      'the window to be reported closed'
    )
    expect(told.filter((data) => data.includes('clientDisconnected'))).toEqual(
      []
    )
    await closeWorker(controller)
  })
})
