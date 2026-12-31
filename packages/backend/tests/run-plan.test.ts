import os from 'node:os'

import type { FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { TESTS_API, WS_PATHS, WS_SCOPE } from '@wdio/devtools-shared'

import { baselineStore } from '../src/baselineStore.js'
import { announceRunPlan, start, stop } from '../src/index.js'
import * as utils from '../src/utils.js'

vi.mock('../src/utils.js', () => ({
  getDevtoolsApp: vi.fn(),
  getCollectorSource: vi.fn()
}))

const PLAN = { files: { '/a.ts': 2, '/b.ts': 3 } }

let server: FastifyInstance
let port: number
beforeEach(async () => {
  vi.mocked(utils.getDevtoolsApp).mockResolvedValue(os.tmpdir())
  vi.mocked(utils.getCollectorSource).mockResolvedValue('// collector')
  ;({ server, port } = await start({ port: 0 }))
})
afterEach(async () => {
  await stop()
  await server.close()
})

async function connect(
  path: string
): Promise<{ socket: WebSocket; plans: unknown[] }> {
  const socket = new WebSocket(`ws://localhost:${port}${path}`)
  const plans: unknown[] = []
  socket.on('message', (raw) => {
    const { scope, data } = JSON.parse(String(raw))
    if (scope === WS_SCOPE.runPlan) {
      plans.push(data)
    }
  })
  await new Promise((resolve) => socket.once('open', resolve))
  return { socket, plans }
}

describe('run plan', () => {
  it('reaches a dashboard that opens after the first worker, until the run is over', async () => {
    announceRunPlan(PLAN)
    await connect(`${WS_PATHS.worker}?runId=plan`)
    const { plans } = await connect(WS_PATHS.client)
    await vi.waitFor(() => expect(plans).toEqual([PLAN]))
    announceRunPlan({})
    await vi.waitFor(() => expect(plans).toEqual([PLAN, {}]))

    const late = await connect(WS_PATHS.client)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(late.plans).toEqual([])
  })

  it('ends with the process that sent it, even when that said nothing', async () => {
    const { plans } = await connect(WS_PATHS.client)
    const { socket } = await connect(WS_PATHS.worker)
    socket.send(JSON.stringify({ scope: WS_SCOPE.runPlan, data: PLAN }))
    await vi.waitFor(() => expect(plans).toEqual([PLAN]))
    socket.close()
    await vi.waitFor(() => expect(plans).toEqual([PLAN, {}]))
  })

  it('counts the tests a Run all runs again from its start, until it ends', async () => {
    const { plans } = await connect(WS_PATHS.client)
    const { socket } = await connect(WS_PATHS.worker)
    const suite = (uid: string, file: string, inside: object) => ({
      [uid]: { uid, file, title: uid, ...inside }
    })
    const tests = (...uids: string[]) => uids.map((uid) => ({ uid }))
    const data = [
      suite('Cart', '/a.ts', {
        tests: tests('a1'),
        // Its steps are in a file of their own; the row's file is the outer one.
        suites: [{ uid: 'totals', file: '/steps.ts', tests: tests('a2', 'a3') }]
      }),
      suite('Menu', '/a.ts', { tests: tests('a4') }),
      suite('Search', '/b.ts', { tests: tests('b1') })
    ]
    socket.send(JSON.stringify({ scope: 'suites', data }))
    const nodes = () => baselineStore.activeRun().nodes
    await vi.waitFor(() => expect(nodes().has('b1')).toBe(true))

    const ask = (body: object) =>
      server.inject({ method: 'POST', url: TESTS_API.run, payload: body })
    const launchCommand = 'node -e "setTimeout(Object,200)"'
    await ask({ uid: 'a1', entryType: 'test', rerunCommand: launchCommand })
    expect(plans).toEqual([])

    await ask({ uid: '*', entryType: 'suite', runAll: true, launchCommand })
    await vi.waitFor(() =>
      expect(plans).toEqual([{ files: { '/a.ts': 4, '/b.ts': 1 } }])
    )
    await vi.waitFor(() => expect(plans.at(-1)).toEqual({}))
  })

  it('keeps the count of a Run all that takes the place of another', async () => {
    const { plans } = await connect(WS_PATHS.client)
    const { socket } = await connect(WS_PATHS.worker)
    const data = [{ A: { uid: 'A', file: '/a.ts', tests: [{ uid: 'a1' }] } }]
    socket.send(JSON.stringify({ scope: 'suites', data }))
    await vi.waitFor(() =>
      expect(baselineStore.activeRun().nodes.has('a1')).toBe(true)
    )
    const payload = {
      uid: '*',
      entryType: 'suite',
      runAll: true,
      launchCommand: 'node -e "setTimeout(Object,3000)"'
    }
    const ask = () =>
      server.inject({ method: 'POST', url: TESTS_API.run, payload })
    await ask()
    await ask()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(plans.at(-1)).toEqual({ files: { '/a.ts': 1 } })
    await server.inject({ method: 'POST', url: TESTS_API.stop })
    await vi.waitFor(() => expect(plans.at(-1)).toEqual({}))
  })
})
