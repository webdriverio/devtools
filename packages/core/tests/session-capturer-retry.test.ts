// Regression: messages published before a retried connection opens are delivered, and `waitForConnection` resolves true.

import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import { SessionCapturerBase } from '../src/session-capturer.js'

class TestSessionCapturer extends SessionCapturerBase {
  dropped: string[] = []
  protected override onUpstreamDrop(event: string): void {
    this.dropped.push(event)
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, 'localhost', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })
}

let server: WebSocketServer | undefined
let capturer: TestSessionCapturer | undefined

afterEach(async () => {
  await capturer?.closeWebSocket()
  capturer = undefined
  server?.clients.forEach((client) => client.terminate())
  await new Promise<void>((resolve) =>
    server ? server.close(() => resolve()) : resolve()
  )
  server = undefined
})

describe('a worker socket refused at first', () => {
  it('delivers what was published before the backend came up, in order', async () => {
    const port = await freePort()
    capturer = new TestSessionCapturer({ hostname: 'localhost', port })
    await new Promise((resolve) => setTimeout(resolve, 50))
    capturer.sendUpstream('metadata', { n: 1 })
    capturer.sendUpstream('suites', { n: 2 })

    server = new WebSocketServer({ port, host: 'localhost' })
    const received: string[] = []
    server.on('connection', (socket) =>
      socket.on('message', (raw) =>
        received.push(JSON.parse(String(raw)).scope)
      )
    )

    expect(await capturer.waitForConnection(5000)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(received).toEqual(['metadata', 'suites'])
  })

  // Regression: closing between retries kept the queued messages, screenshots included, for the capturer's life.
  it('releases what it held when closed between retries', async () => {
    const port = await freePort()
    capturer = new TestSessionCapturer({ hostname: 'localhost', port })
    await new Promise((resolve) => setTimeout(resolve, 50))
    capturer.sendUpstream('screencast', { n: 1 })
    await capturer.closeWebSocket()
    expect(capturer.dropped).toEqual(['screencast'])
  })
})
