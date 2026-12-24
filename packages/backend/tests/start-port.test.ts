// `start({ port: 0 })` binds a port the OS picks, as `listen(0)` does, not the default port: tests that run in parallel each ask for 0.

import net from 'node:net'
import os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import getPort from 'get-port'

import { start, stop } from '../src/index.js'
import { DEFAULT_PORT } from '../src/constants.js'
import * as utils from '../src/utils.js'

vi.mock('get-port', async (original) => {
  const { default: real } = await original<{ default: typeof getPort }>()
  return { default: vi.fn(real) }
})
vi.mock('../src/utils.js', () => ({
  getDevtoolsApp: vi.fn(),
  getCollectorSource: vi.fn()
}))

afterEach(async () => {
  await stop()
})

describe('start port', () => {
  it('binds a port the OS picks when given port 0', async () => {
    vi.mocked(utils.getDevtoolsApp).mockResolvedValue(os.tmpdir())
    vi.mocked(utils.getCollectorSource).mockResolvedValue('// collector')
    const { server, port } = await start({ port: 0 })
    const address = server.server.address()
    expect(port).not.toBe(DEFAULT_PORT)
    expect(typeof address === 'object' && address?.port).toBe(port)
  })

  // Regression: two runs started together both found the same port free, and the second one crashed.
  it('takes another port when the free one is taken before it binds', async () => {
    vi.mocked(utils.getDevtoolsApp).mockResolvedValue(os.tmpdir())
    vi.mocked(utils.getCollectorSource).mockResolvedValue('// collector')
    const other = net.createServer()
    await new Promise<void>((done) => other.listen(0, 'localhost', done))
    const taken = (other.address() as net.AddressInfo).port
    vi.mocked(getPort).mockResolvedValueOnce(taken)
    try {
      const { server, port } = await start({ port: taken })
      expect(port).not.toBe(taken)
      expect(server.server.listening).toBe(true)
    } finally {
      other.close()
    }
  })
})
