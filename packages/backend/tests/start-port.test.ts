// `start({ port: 0 })` binds a port the OS picks, as `listen(0)` does, not the default port: tests that run in parallel each ask for 0.

import os from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { start, stop } from '../src/index.js'
import { DEFAULT_PORT } from '../src/constants.js'
import * as utils from '../src/utils.js'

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
})
