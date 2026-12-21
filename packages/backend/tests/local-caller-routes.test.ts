import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance, InjectOptions } from 'fastify'
import {
  BASELINE_API,
  TESTS_API,
  baselineResponsesPath
} from '@wdio/devtools-shared'

import { start } from '../src/index.js'
import { testRunner } from '../src/runner.js'
import * as utils from '../src/utils.js'

vi.mock('../src/utils.js', () => ({
  getDevtoolsApp: vi.fn(),
  getCollectorSource: vi.fn()
}))

let server: FastifyInstance | undefined
let port = 0

beforeEach(async () => {
  vi.mocked(utils.getDevtoolsApp).mockResolvedValue(os.tmpdir())
  vi.mocked(utils.getCollectorSource).mockResolvedValue('// collector')
  const started = await start({ port: 0 })
  server = started.server
  port = started.port
})

afterEach(async () => {
  await server?.close()
  server = undefined
  vi.restoreAllMocks()
})

const RUN_BODY = { uid: 'spec.ts', entryType: 'suite', specFile: '/spec.ts' }

const ROUTES: InjectOptions[] = [
  { method: 'POST', url: TESTS_API.run, payload: RUN_BODY },
  { method: 'POST', url: TESTS_API.stop, payload: {} },
  {
    method: 'POST',
    url: BASELINE_API.preserve,
    payload: { testUid: 'spec.ts', scope: 'test' }
  },
  { method: 'POST', url: BASELINE_API.clear, payload: { testUid: 'spec.ts' } },
  { method: 'GET', url: '/api/baseline/spec.ts?scope=test' },
  { method: 'GET', url: baselineResponsesPath('spec.ts') }
]

const ATTACKS: Array<[string, InjectOptions['headers'], string?]> = [
  [
    'a rebound Host',
    { host: 'attacker.example:3000', origin: 'http://attacker.example:3000' }
  ],
  ['a foreign Origin', { origin: 'http://attacker.example' }],
  ['a connection from another machine', {}, '192.168.1.10']
]

describe('the run, stop and baseline routes take only callers on this machine', () => {
  for (const route of ROUTES) {
    for (const [name, headers, remoteAddress] of ATTACKS) {
      it(`refuses ${name} on ${route.method} ${route.url}`, async () => {
        const run = vi.spyOn(testRunner, 'run').mockResolvedValue()
        const stop = vi.spyOn(testRunner, 'stop').mockReturnValue()
        const response = await server!.inject({
          ...route,
          headers: { host: `localhost:${port}`, ...headers },
          ...(remoteAddress ? { remoteAddress } : {})
        })
        expect(response.statusCode).toBe(403)
        expect(run).not.toHaveBeenCalled()
        expect(stop).not.toHaveBeenCalled()
      })
    }
  }

  it('runs and stops for the dashboard this backend serves', async () => {
    const run = vi.spyOn(testRunner, 'run').mockResolvedValue()
    const stop = vi.spyOn(testRunner, 'stop').mockReturnValue()
    const headers = {
      host: `localhost:${port}`,
      origin: `http://localhost:${port}`
    }
    const started = await server!.inject({ ...ROUTES[0], headers })
    const stopped = await server!.inject({ ...ROUTES[1], headers })
    expect(started.statusCode).toBe(200)
    expect(stopped.statusCode).toBe(200)
    expect(run).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()
  })

  it('serves a preserved run to a local adapter, which sends no Origin', async () => {
    const response = await server!.inject({
      ...ROUTES[4],
      headers: { host: `127.0.0.1:${port}` }
    })
    expect(response.statusCode).toBe(200)
  })
})
