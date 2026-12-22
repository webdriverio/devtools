// Which binds get the dashboard's MCP tools, and the address recorded for `devtools-mcp`.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_API } from '@wdio/devtools-shared'

const warn = vi.hoisted(() => vi.fn())
vi.mock('@wdio/logger', () => ({
  default: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

import { baselineStore } from '../src/baselineStore.js'
import { enableDashboardMcp } from '../src/mcp/enable.js'

const PORT = 3002

let home = ''
let server: FastifyInstance

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-home-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  server = Fastify()
  warn.mockClear()
})

afterEach(async () => {
  await server.close()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

function enable(host: string) {
  return enableDashboardMcp(server, baselineStore, {
    host,
    port: PORT,
    workerConnected: () => false
  })
}

const recordFile = () =>
  path.join(home, '.wdio-devtools', 'live', `${PORT}.json`)

describe('enableDashboardMcp', () => {
  for (const host of ['0.0.0.0', '::']) {
    it(`records localhost for a ${host} bind`, () => {
      const forget = enable(host)!()
      expect(JSON.parse(fs.readFileSync(recordFile(), 'utf8'))).toMatchObject({
        url: `http://localhost:${PORT}`
      })
      forget()
    })
  }

  it('neither serves nor records MCP on a bind off loopback, and says why', async () => {
    expect(enable('192.168.1.10')).toBeUndefined()
    const status = await server.inject({
      url: LIVE_API.status,
      headers: { host: `localhost:${PORT}` }
    })
    expect(status.statusCode).toBe(404)
    expect(fs.existsSync(recordFile())).toBe(false)
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/mcp needs a loopback bind.*192\.168\.1\.10/)
    )
  })
})
