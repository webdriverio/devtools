/**
 * The worker socket gave up on its first refused connection. The adapter then
 * waited out its whole dashboard timeout with no socket, and the run's capture
 * never reached the dashboard.
 */

import net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { WorkerConnection } from '../src/worker-connection.js'

const RETRY_MS = 50

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, 'localhost', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })
}

function handlers() {
  return {
    created: vi.fn<(ws: WebSocket) => void>(),
    open: vi.fn(),
    message: vi.fn(),
    error: vi.fn(),
    closed: vi.fn()
  }
}

let server: WebSocketServer | undefined
let connection: WorkerConnection | undefined

afterEach(async () => {
  connection?.cancel()
  connection = undefined
  // close() waits for connected clients, and the socket that opened is still connected.
  server?.clients.forEach((client) => client.terminate())
  await new Promise<void>((resolve) =>
    server ? server.close(() => resolve()) : resolve()
  )
  server = undefined
})

describe('WorkerConnection', () => {
  it('connects once the backend starts listening after the first attempt', async () => {
    const port = await freePort()
    const on = handlers()
    connection = new WorkerConnection(`ws://localhost:${port}/worker`, on, {
      retries: 4,
      retryMs: RETRY_MS
    })
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS / 2))
    server = new WebSocketServer({ port, host: 'localhost' })

    expect(await connection.settled).toBe(true)
    expect(on.open).toHaveBeenCalledTimes(1)
    expect(on.error).not.toHaveBeenCalled()
    expect(on.closed).not.toHaveBeenCalled()
    expect(on.created.mock.calls.length).toBeGreaterThan(1)
  })

  it('reports one error, after the last attempt, when nothing ever listens', async () => {
    const port = await freePort()
    const on = handlers()
    connection = new WorkerConnection(`ws://localhost:${port}/worker`, on, {
      retries: 2,
      retryMs: RETRY_MS
    })

    expect(await connection.settled).toBe(false)
    expect(on.created).toHaveBeenCalledTimes(3)
    expect(on.error).toHaveBeenCalledTimes(1)
    expect(on.closed).toHaveBeenCalledTimes(1)
    expect(connection.retrying).toBe(false)
  })

  it('is retrying between attempts, so callers can hold messages back', async () => {
    const port = await freePort()
    connection = new WorkerConnection(
      `ws://localhost:${port}/worker`,
      handlers(),
      {
        retries: 4,
        retryMs: 1000
      }
    )
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(connection.retrying).toBe(true)
  })

  it('makes no further attempt once cancelled', async () => {
    const port = await freePort()
    const on = handlers()
    connection = new WorkerConnection(`ws://localhost:${port}/worker`, on, {
      retries: 4,
      retryMs: RETRY_MS
    })
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS / 2))
    connection.cancel()
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS * 4))
    expect(on.created).toHaveBeenCalledTimes(1)
    expect(connection.retrying).toBe(false)
  })
})
