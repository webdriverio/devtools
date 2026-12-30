import os from 'node:os'

import type { FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { WS_PATHS, WS_SCOPE } from '@wdio/devtools-shared'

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
})
