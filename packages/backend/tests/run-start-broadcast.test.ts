/**
 * Two unrelated events share the `clearExecutionData` scope: a run STARTING,
 * and a single entry resetting inside a run already in flight (Nightwatch
 * re-emits a cucumber scenario suite that way). Only the sender can tell them
 * apart, so the run route marks its own with `runStart` and the dashboard stops
 * inferring intent from the uid — inferring it is what made the second rerun of
 * a session keep the first one's actions, console and network rows.
 *
 * This asserts the flag actually leaves the backend: the app-side fix reads it,
 * so dropping it here would silently restore the bug with every app test still
 * green.
 */

import os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { FastifyInstance } from 'fastify'
import { RUN_OVERTAKEN_STATUS, WS_PATHS, WS_SCOPE } from '@wdio/devtools-shared'
import { dashboardIsOpen, start } from '../src/index.js'
import * as utils from '../src/utils.js'

vi.mock('../src/utils.js', () => ({
  getDevtoolsApp: vi.fn(),
  getCollectorSource: vi.fn()
}))

const WAIT_TIMEOUT_MS = 2000

let server: FastifyInstance | undefined

afterEach(async () => {
  await server?.close()
  server = undefined
  vi.restoreAllMocks()
})

async function bootWithClient(): Promise<{
  server: FastifyInstance
  frames: Array<{ scope: string; data: Record<string, unknown> }>
  port: number
  client: WebSocket
}> {
  vi.mocked(utils.getDevtoolsApp).mockResolvedValue(os.tmpdir())
  vi.mocked(utils.getCollectorSource).mockResolvedValue('// collector')
  const started = await start({ port: 0 })
  server = started.server

  // A real dashboard client, because the flag travels over the socket rather
  // than in the POST response — popouts see nothing else.
  const socket = new WebSocket(
    `ws://localhost:${started.port}${WS_PATHS.client}`
  )
  const frames: Array<{ scope: string; data: Record<string, unknown> }> = []
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve())
    socket.once('error', reject)
  })
  return { server: started.server, frames, port: started.port, client: socket }
}

async function clearFrame(
  frames: Array<{ scope: string; data: Record<string, unknown> }>
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS
  while (Date.now() < deadline) {
    const found = frames.find(
      (frame) => frame.scope === WS_SCOPE.clearExecutionData
    )
    if (found) {
      return found.data
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('timed out waiting for a clearExecutionData frame')
}

describe('a run start announces itself as one', () => {
  it('marks the clear it broadcasts with runStart', async () => {
    const { server: app, frames } = await bootWithClient()
    const { testRunner } = await import('../src/runner.js')
    vi.spyOn(testRunner, 'run').mockResolvedValue()

    const response = await app.inject({
      method: 'POST',
      url: '/api/tests/run',
      payload: {
        uid: 'examples/test_login.py',
        entryType: 'suite'
      }
    })

    expect(response.statusCode).toBe(200)
    expect(await clearFrame(frames)).toEqual({
      uid: 'examples/test_login.py',
      entryType: 'suite',
      runStart: true
    })
  })

  it('names every test of a run of several, and refuses a malformed one', async () => {
    const { server: app, frames } = await bootWithClient()
    const { testRunner } = await import('../src/runner.js')
    const run = vi.spyOn(testRunner, 'run').mockResolvedValue()
    run.mockClear()
    // An earlier case's frames are replayed to this client as it connects.
    await new Promise((resolve) => setTimeout(resolve, 100))
    frames.length = 0
    const ask = (groups: unknown, parallel: unknown = 2) =>
      app.inject({
        method: 'POST',
        url: '/api/tests/run',
        payload: { uid: 'a', entryType: 'test', groups, parallel }
      })

    for (const groups of [[], [[]], ['a'], [[{ uid: 'a' }]]]) {
      expect((await ask(groups)).statusCode).toBe(400)
    }
    for (const parallel of [0, 1.5, 'abc']) {
      const several = [[{ uid: 'a', entryType: 'test' }]]
      expect((await ask(several, parallel)).statusCode).toBe(400)
    }
    expect(run).not.toHaveBeenCalled()

    const [a, b, c] = ['a', 'b', 'c'].map((uid) => ({
      uid,
      entryType: 'test' as const
    }))
    expect((await ask([[a, b], [c]])).statusCode).toBe(200)
    expect(await clearFrame(frames)).toEqual({
      entries: [a, b, c],
      runStart: true
    })
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ groups: [[a, b], [c]], parallel: 2 })
    )
  })

  it('clears the whole tree for a Run all, whatever suites it names', async () => {
    const { server: app, frames } = await bootWithClient()
    const { testRunner } = await import('../src/runner.js')
    vi.spyOn(testRunner, 'run').mockResolvedValue()
    await new Promise((resolve) => setTimeout(resolve, 100))
    frames.length = 0
    await app.inject({
      method: 'POST',
      url: '/api/tests/run',
      payload: {
        uid: '*',
        entryType: 'suite',
        runAll: true,
        groups: [[{ uid: 'a', entryType: 'suite' }]],
        parallel: 2
      }
    })
    expect(await clearFrame(frames)).toEqual({
      uid: '*',
      entryType: 'suite',
      runStart: true
    })
  })

  // Regression: the tests it left out went on spinning, though their run was stopped for it.
  it('ends the tests of a run whose place it takes', async () => {
    const { server: app, frames } = await bootWithClient()
    const { testRunner } = await import('../src/runner.js')
    vi.spyOn(testRunner, 'run').mockResolvedValue()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const ask = (uid: string, groups?: unknown) =>
      app.inject({
        method: 'POST',
        url: '/api/tests/run',
        payload: { uid, entryType: 'test', groups }
      })
    const [one, two] = ['one', 'two'].map((uid) => ({ uid, entryType: 'test' }))
    await ask('one', [[one], [two]])
    vi.spyOn(testRunner, 'rerunning', 'get').mockReturnValue(true)
    await ask('one')
    const told = () =>
      frames.filter(
        ({ data }) => data?.uid === 'one' || data?.entries || data?.uids
      )
    await vi.waitFor(() => expect(told().length).toBeGreaterThan(2))
    expect(told().slice(-2)).toMatchObject([
      { scope: WS_SCOPE.testStopped, data: { uids: ['one', 'two'] } },
      { scope: WS_SCOPE.clearExecutionData, data: { uid: 'one' } }
    ])
  })

  it('ends once its last dashboard has gone, and a reload keeps it', async () => {
    const { port, client } = await bootWithClient()
    const { testRunner } = await import('../src/runner.js')
    vi.spyOn(testRunner, 'rerunning', 'get').mockReturnValue(true)
    const stop = vi.spyOn(testRunner, 'stop')
    const gone = async (socket: WebSocket) => {
      socket.close()
      await vi.waitFor(() => expect(dashboardIsOpen()).toBe(false))
    }
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      await gone(client)
      const back = new WebSocket(`ws://localhost:${port}${WS_PATHS.client}`)
      await new Promise((resolve) => back.once('open', resolve))
      vi.advanceTimersByTime(6000)
      expect(stop).not.toHaveBeenCalled()

      await gone(back)
      vi.advanceTimersByTime(6000)
      expect(stop).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  // Regression: with the dashboard open twice, each one's rerun stopped the other's.
  it('starts one run for a save, however many dashboards ask for it', async () => {
    const { server: app } = await bootWithClient()
    const { testRunner } = await import('../src/runner.js')
    const run = vi.spyOn(testRunner, 'run').mockResolvedValue()
    run.mockClear()
    const ask = (save: number) =>
      app.inject({
        method: 'POST',
        url: '/api/tests/run',
        payload: { uid: 'saved', entryType: 'test', save }
      })
    expect((await ask(1)).statusCode).toBe(200)
    expect((await ask(1)).statusCode).toBe(200)
    expect(run).toHaveBeenCalledTimes(1)
    await ask(2)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('starts nothing for a waiting rerun that was overtaken', async () => {
    const { server: app, frames } = await bootWithClient()
    const { testRunner } = await import('../src/runner.js')
    const run = vi.spyOn(testRunner, 'run').mockResolvedValue()
    run.mockClear()
    vi.spyOn(testRunner, 'rerunEnded')
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
    const ask = () =>
      app.inject({
        method: 'POST',
        url: '/api/tests/run',
        payload: { uid: 'a', entryType: 'test', afterRun: true }
      })

    expect((await ask()).statusCode).toBe(RUN_OVERTAKEN_STATUS)
    expect(run).not.toHaveBeenCalled()
    expect(frames.filter(({ data }) => data?.uid === 'a')).toEqual([])

    await ask()
    expect(run).toHaveBeenCalledTimes(1)
  })
})
