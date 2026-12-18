// The live status read against a stand-in backend over real HTTP; the backend's own side is held in live-routes.test.ts.

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LIVE_API,
  type LiveDashboardRecord,
  type LiveRunStatus
} from '@wdio/devtools-shared'

import {
  CHOOSE_LIVE_DASHBOARD,
  liveBackend,
  LiveDashboardSelection,
  liveRunState,
  NO_LIVE_DASHBOARD
} from '../src/mcp/live-selection.js'

const STATUS: LiveRunStatus = {
  startedAt: 1,
  workerConnected: true,
  framework: 'mocha',
  counts: { passed: 0, failed: 1, skipped: 0, pending: 0, running: 0 },
  tests: [{ uid: 'f', title: 'logs in', state: 'failed', preserved: false }]
}

let server: Server
let backend = ''

beforeEach(async () => {
  server = createServer((request, response) => {
    const known = request.url === LIVE_API.status
    response
      .writeHead(known ? 200 : 404, { 'content-type': 'application/json' })
      .end(JSON.stringify(known ? STATUS : { error: 'no route' }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  backend = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve))
})

describe('liveBackend', () => {
  it('takes a loopback address only', () => {
    expect(liveBackend('http://localhost:3000').port).toBe('3000')
    expect(liveBackend('http://[::1]:3000').hostname).toBe('[::1]')
    expect(() => liveBackend('http://192.168.1.10:3000')).toThrow(
      /this machine only/
    )
    expect(() => liveBackend('file:///etc/passwd')).toThrow(/this machine only/)
  })
})

describe('liveRunState', () => {
  it('reads the run as the backend holds it', async () => {
    expect(await liveRunState(backend)).toEqual(STATUS)
  })

  it('says when no backend answers', async () => {
    await new Promise((resolve) => server.close(resolve))
    await expect(liveRunState(backend)).rejects.toThrow(
      /No devtools backend answered/
    )
    server.listen(0)
  })
})

// Ports nothing listens on, so a choice lists the record without its run.
const record = (port: number, startedAt: number): LiveDashboardRecord => ({
  url: `http://127.0.0.1:${port}`,
  pid: 1,
  startedAt,
  cwd: `/project-${port}`
})

describe('LiveDashboardSelection', () => {
  it('uses the only dashboard, and keeps it when a second one starts', async () => {
    let running = [record(1, 1)]
    const selection = new LiveDashboardSelection(() => running)
    expect(await selection.target()).toEqual({ url: 'http://127.0.0.1:1' })
    running = [record(2, 2), record(1, 1)]
    expect(await selection.target()).toEqual({ url: 'http://127.0.0.1:1' })
  })

  it('offers the choices when several run and none was picked', async () => {
    const selection = new LiveDashboardSelection(() => [
      record(2, 2),
      record(1, 1)
    ])
    const target = await selection.target()
    expect(target).toMatchObject({ reply: CHOOSE_LIVE_DASHBOARD })
    expect(
      'choices' in target && target.choices?.map((c) => [c.port, c.folder])
    ).toEqual([
      [2, '/project-2'],
      [1, '/project-1']
    ])
  })

  it('says the picked one closed and offers the rest, or none', async () => {
    let running = [record(3, 3), record(2, 2), record(1, 1)]
    const selection = new LiveDashboardSelection(() => running)
    selection.select(3)
    running = [record(2, 2), record(1, 1)]
    expect(await selection.target()).toMatchObject({
      reply: `The dashboard on port 3 has closed. ${CHOOSE_LIVE_DASHBOARD}`
    })
    running = []
    expect(await selection.target()).toEqual({ reply: NO_LIVE_DASHBOARD })
  })

  it('refuses a port no dashboard runs on, naming the ones that do', () => {
    const selection = new LiveDashboardSelection(() => [record(2, 2)])
    expect(() => selection.select(9)).toThrow(/port 9\. Running: 2\./)
  })
})
