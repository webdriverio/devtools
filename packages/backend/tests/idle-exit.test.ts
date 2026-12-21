// `idleExit` fires once a dashboard has come and gone and no test process remains, never while either is connected.

import os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { WS_PATHS } from '@wdio/devtools-shared'
import { start, stop } from '../src/index.js'
import * as utils from '../src/utils.js'

vi.mock('../src/utils.js', () => ({
  getDevtoolsApp: vi.fn(),
  getCollectorSource: vi.fn()
}))

// Generous, so a slow handshake on a loaded runner still counts as a reload.
const AFTER_MS = 500
// Long enough for a missed or early idle callback to show.
const SETTLE_MS = AFTER_MS * 3

afterEach(async () => {
  await stop()
  vi.restoreAllMocks()
})

async function boot(onIdle: () => void): Promise<number> {
  vi.mocked(utils.getDevtoolsApp).mockResolvedValue(os.tmpdir())
  vi.mocked(utils.getCollectorSource).mockResolvedValue('// collector')
  const { port } = await start({
    port: 0,
    idleExit: { afterMs: AFTER_MS, onIdle }
  })
  return port
}

async function open(port: number, path: string): Promise<WebSocket> {
  const socket = new WebSocket(`ws://localhost:${port}${path}`)
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve())
    socket.once('error', reject)
  })
  return socket
}

async function close(socket: WebSocket): Promise<void> {
  await new Promise<void>((resolve) => {
    socket.once('close', () => resolve())
    socket.close()
  })
}

const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS))

describe('idle exit', () => {
  it('calls onIdle once the dashboard and the test process are both gone', async () => {
    const onIdle = vi.fn()
    const port = await boot(onIdle)
    const dashboard = await open(port, WS_PATHS.client)
    const worker = await open(port, `${WS_PATHS.worker}?runId=a`)
    await close(worker)
    await close(dashboard)
    await settle()
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('waits while the test process is still connected', async () => {
    const onIdle = vi.fn()
    const port = await boot(onIdle)
    const dashboard = await open(port, WS_PATHS.client)
    const worker = await open(port, `${WS_PATHS.worker}?runId=a`)
    await close(dashboard)
    await settle()
    expect(onIdle).not.toHaveBeenCalled()
    await close(worker)
    await settle()
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('survives a dashboard reload within the grace period', async () => {
    const onIdle = vi.fn()
    const port = await boot(onIdle)
    await close(await open(port, WS_PATHS.client))
    const reloaded = await open(port, WS_PATHS.client)
    await settle()
    expect(onIdle).not.toHaveBeenCalled()
    await close(reloaded)
  })

  it('stays quiet after a deliberate stop', async () => {
    const onIdle = vi.fn()
    const port = await boot(onIdle)
    await open(port, WS_PATHS.client)
    await stop()
    await settle()
    expect(onIdle).not.toHaveBeenCalled()
  })

  it('keeps serving a run no dashboard has opened yet', async () => {
    const onIdle = vi.fn()
    const port = await boot(onIdle)
    await close(await open(port, `${WS_PATHS.worker}?runId=a`))
    await settle()
    expect(onIdle).not.toHaveBeenCalled()
  })
})
