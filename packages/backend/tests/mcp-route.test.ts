/**
 * The dashboard's tools over MCP, end to end: a backend started with `mcp`
 * serves them at `/mcp` to a real MCP client, records where it runs for
 * `devtools-mcp`, and forgets that record when it stops.
 */

import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import {
  LIVE_API,
  RUN_ALL_UID,
  type RunnerRequestBody
} from '@wdio/devtools-shared'

import { start, stop } from '../src/index.js'
import { baselineStore } from '../src/baselineStore.js'
import { testRunner } from '../src/runner.js'
import { DASHBOARD_TOOLS } from '../src/mcp/tools.js'
import { forwardingHandlers } from '../src/mcp/forward.js'
import { liveDashboards } from '../src/mcp/discovery.js'
import {
  CHOOSE_LIVE_DASHBOARD,
  LiveDashboardSelection,
  NO_LIVE_DASHBOARD
} from '../src/mcp/live-selection.js'
import * as utils from '../src/utils.js'

vi.mock('../src/utils.js', () => ({
  getDevtoolsApp: vi.fn(),
  getCollectorSource: vi.fn()
}))

const T0 = 1_800_000_000_000
const FAILED = 'spec.ts::logs in'
const PASSED = 'spec.ts::opens the page'

let home = ''
let port = 0
let client: Client | undefined

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-home-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  baselineStore.resetActiveRun()
  baselineStore.clearAll()
  vi.mocked(utils.getDevtoolsApp).mockResolvedValue(os.tmpdir())
  vi.mocked(utils.getCollectorSource).mockResolvedValue('// collector')
  port = (await start({ port: 0, mcp: true })).port
})

afterEach(async () => {
  await client?.close()
  client = undefined
  await stop()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

function test(uid: string, title: string, at: number, state: string) {
  return {
    uid,
    title,
    fullTitle: `spec ${title}`,
    file: '/project/spec.ts',
    start: at,
    end: at + 1000,
    state,
    ...(state === 'failed' ? { error: { message: 'expected 2 to be 3' } } : {})
  }
}

function recordRun(): void {
  baselineStore.recordEvent('metadata', {
    sessionId: 'session-1',
    options: { framework: 'mocha' }
  })
  baselineStore.recordEvent('suites', [
    {
      'spec.ts': {
        uid: 'spec.ts',
        title: 'spec',
        file: '/project/spec.ts',
        start: T0,
        end: T0 + 2000,
        tests: [
          test(PASSED, 'opens the page', T0, 'passed'),
          test(FAILED, 'logs in', T0 + 1000, 'failed')
        ],
        suites: []
      }
    }
  ])
  baselineStore.recordEvent('commands', [
    {
      command: 'url',
      args: ['https://site.test'],
      timestamp: T0 + 100,
      testUid: PASSED
    },
    {
      command: 'click',
      args: ['#login'],
      timestamp: T0 + 1200,
      testUid: FAILED,
      error: { name: 'Error', message: 'no such element #login' }
    }
  ])
}

async function connect(): Promise<Client> {
  client = new Client({ name: 'test', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://localhost:${port}${LIVE_API.mcp}`)
    )
  )
  return client
}

const ENVELOPE = /^<trace-data-([0-9a-f]{12})>\n([\s\S]*)\n<\/trace-data-\1>$/

async function call<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const result = (await client!.callTool({
    name,
    arguments: args
  })) as CallToolResult
  const item = result.content[0]
  const text = item?.type === 'text' ? item.text : ''
  expect(result.isError, text).toBeFalsy()
  const match = ENVELOPE.exec(text)
  return (match ? JSON.parse(match[2]!) : text) as T
}

describe('the dashboard over MCP', () => {
  it('lists every dashboard tool', async () => {
    const tools = (await (await connect()).listTools()).tools.map((t) => t.name)
    expect(tools.sort()).toEqual(DASHBOARD_TOOLS.map((t) => t.name).sort())
  })

  it('reads the run: status, a failed test as a trace, and its failed action', async () => {
    recordRun()
    await connect()
    const status = await call<{ items: { uid: string; state: string }[] }>(
      'live_status'
    )
    expect(status.items.map((t) => [t.uid, t.state])).toEqual([
      [FAILED, 'failed'],
      [PASSED, 'passed']
    ])
    const opened = await call<{ trace: string; summary: { outcome: string } }>(
      'live_open',
      { uid: FAILED }
    )
    expect(opened.summary.outcome).toBe('failed')
    const errors = await call<{ items: { kind: string; callId?: string }[] }>(
      'trace_errors',
      { trace: opened.trace }
    )
    const failed = errors.items.find((e) => e.kind === 'action')!
    const detail = await call<{ error: { message: string } }>('trace_action', {
      trace: opened.trace,
      callId: failed.callId
    })
    expect(detail.error.message).toBe('no such element #login')
  })

  it('tries a selector on the page a failed action left', async () => {
    recordRun()
    baselineStore.recordEvent('mutations', [
      {
        type: 'childList',
        url: 'https://site.test/login',
        timestamp: T0 + 1100,
        removedNodes: [],
        addedNodes: [
          {
            type: 'html',
            props: {
              children: {
                type: 'button',
                props: { id: 'sign-in', children: 'Login' }
              }
            }
          }
        ]
      }
    ])
    await connect()
    const { trace } = await call<{ trace: string }>('live_open', {
      uid: FAILED
    })
    const errors = await call<{ items: { callId?: string }[] }>(
      'trace_errors',
      { trace }
    )
    const { callId } = errors.items[0]!
    expect(
      await call('trace_test_selector', { trace, callId, selector: '#login' })
    ).toMatchObject({ total: 0 })
    expect(
      await call('trace_test_selector', {
        trace,
        callId,
        selector: 'button=Login'
      })
    ).toMatchObject({
      total: 1,
      items: [{ tag: 'button', text: 'Login' }]
    })
  })

  // Regression: one assertion that quoted a whole page took more than the answer may hold.
  it("cuts a test's error, as the list of a trace's errors does", async () => {
    recordRun()
    baselineStore.activeRun().nodes.get(FAILED)!.error = {
      name: 'Error',
      message: 'x'.repeat(50_000)
    }
    await connect()
    const { items } = await call<{ items: { error?: string }[] }>(
      'live_status',
      { state: 'failed' }
    )
    expect(items[0]!.error!.length).toBeLessThan(400)
    expect(items[0]!.error).toContain('50000 chars')
  })

  it('reruns with Preserve & Rerun, compares, and stops, as the dashboard does', async () => {
    recordRun()
    await connect()
    const run = vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    const stopped = vi.spyOn(testRunner, 'stop').mockImplementation(() => {})
    expect(
      await call('live_rerun', { testUid: FAILED, preserve: true })
    ).toMatch(/started, compared with its preserved run/)
    expect(run.mock.calls[0]![0] as RunnerRequestBody).toMatchObject({
      uid: FAILED,
      preserveBaseline: true,
      framework: 'mocha'
    })
    const compared = await call<{ outcome: { a: string; b: string } }>(
      'live_compare',
      { uid: FAILED }
    )
    expect(compared.outcome).toEqual({ a: 'failed', b: 'failed' })
    await call('live_stop')
    expect(stopped).toHaveBeenCalled()
  })

  it("runs every test with testUid '*', as the dashboard's Run All does", async () => {
    recordRun()
    await connect()
    const run = vi.spyOn(testRunner, 'run').mockResolvedValue(undefined)
    expect(await call('live_rerun', { testUid: RUN_ALL_UID })).toMatch(
      /Rerun of \* started/
    )
    expect(run.mock.calls[0]![0] as RunnerRequestBody).toMatchObject({
      uid: RUN_ALL_UID,
      entryType: 'suite',
      runAll: true,
      preserveBaseline: false,
      framework: 'mocha'
    })
    const preserved = (await client!.callTool({
      name: 'live_rerun',
      arguments: { testUid: RUN_ALL_UID, preserve: true }
    })) as CallToolResult
    expect(preserved.isError).toBe(true)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('says why a tool cannot answer, as an error result', async () => {
    await connect()
    const result = (await client!.callTool({
      name: 'trace_errors',
      arguments: { trace: 'nope' }
    })) as CallToolResult
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toMatch(/open one with live_open/)
  })

  it('refuses a web page and a host that is not this machine', async () => {
    const url = `http://localhost:${port}${LIVE_API.mcp}`
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream'
    }
    const fromPage = await fetch(url, {
      method: 'POST',
      body,
      headers: { ...headers, origin: 'https://evil.test' }
    })
    expect(fromPage.status).toBe(403)
    const rebound = await new Promise<number>((resolve, reject) => {
      const request = http.request(
        {
          host: '127.0.0.1',
          port,
          path: LIVE_API.mcp,
          method: 'POST',
          headers: { ...headers, host: 'attacker.example:80' }
        },
        (response) => resolve(response.statusCode ?? 0)
      )
      request.on('error', reject)
      request.end(body)
    })
    expect(rebound).toBe(403)
    const live = await fetch(`http://localhost:${port}${LIVE_API.status}`, {
      headers: { origin: 'https://evil.test' }
    })
    expect(live.status).toBe(403)
  })

  it('answers requests only: no stream to open and no session to end', async () => {
    const url = `http://localhost:${port}${LIVE_API.mcp}`
    expect((await fetch(url)).status).toBe(405)
    expect((await fetch(url, { method: 'DELETE' })).status).toBe(405)
  })

  it('refuses a trace id no live_open on this dashboard gave', async () => {
    await connect()
    const result = (await client!.callTool({
      name: 'trace_errors',
      arguments: { trace: 't1' }
    })) as CallToolResult
    expect(result.isError).toBe(true)
  })
})

describe('where the dashboard runs, for devtools-mcp', () => {
  it('is recorded while it runs and forgotten when it stops', async () => {
    const file = path.join(home, '.wdio-devtools', 'live', `${port}.json`)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
      url: `http://localhost:${port}`,
      pid: process.pid
    })
    await stop()
    expect(fs.existsSync(file)).toBe(false)
  })
})

describe('devtools-mcp, which forwards to the running dashboard', () => {
  it('finds the dashboard by its record and answers through it', async () => {
    recordRun()
    expect(liveDashboards().map((d) => d.url)).toEqual([
      `http://localhost:${port}`
    ])
    const result = await forwardingHandlers().live_status!({})
    const text =
      result.content[0]?.type === 'text' ? result.content[0].text : ''
    expect(text).toContain(FAILED)
  })

  it('says how to start one when no dashboard is running', async () => {
    const result = await forwardingHandlers(
      new LiveDashboardSelection(() => [])
    ).live_status!({})
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{ type: 'text', text: NO_LIVE_DASHBOARD }])
  })

  it('never forwards to a record naming another machine', () => {
    const dir = path.join(home, '.wdio-devtools', 'live')
    fs.writeFileSync(
      path.join(dir, '4000.json'),
      JSON.stringify({
        url: 'http://attacker.example:4000',
        pid: process.pid,
        startedAt: Date.now() + 1,
        cwd: '/'
      })
    )
    expect(liveDashboards().map((d) => d.url)).toEqual([
      `http://localhost:${port}`
    ])
  })

  it('forgets a record whose dashboard died', () => {
    const dir = path.join(home, '.wdio-devtools', 'live')
    fs.writeFileSync(
      path.join(dir, '9.json'),
      JSON.stringify({
        url: 'http://localhost:9',
        pid: 999_999_999,
        startedAt: Date.now() + 1,
        cwd: '/'
      })
    )
    expect(liveDashboards().map((d) => d.url)).toEqual([
      `http://localhost:${port}`
    ])
    expect(fs.existsSync(path.join(dir, '9.json'))).toBe(false)
  })
})

describe('devtools-mcp with several dashboards running', () => {
  let other: http.Server
  let otherPort = 0
  const textOf = (result: CallToolResult) =>
    result.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')

  // A second dashboard, a pytest run on its own port, that only lists its run.
  beforeEach(async () => {
    other = http.createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          startedAt: T0,
          workerConnected: true,
          framework: 'pytest',
          counts: { passed: 1, failed: 0, skipped: 0, pending: 0, running: 0 },
          tests: [
            {
              uid: 'p',
              title: 'test_checkout',
              state: 'passed',
              preserved: false
            }
          ]
        })
      )
    })
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
    otherPort = (other.address() as { port: number }).port
    fs.writeFileSync(
      path.join(home, '.wdio-devtools', 'live', `${otherPort}.json`),
      JSON.stringify({
        url: `http://127.0.0.1:${otherPort}`,
        pid: process.pid,
        startedAt: Date.now() + 1000,
        cwd: '/shop'
      })
    )
    recordRun()
  })

  afterEach(async () => {
    await new Promise((resolve) => other.close(resolve))
  })

  it('asks none until the user picks, offering each with its port and tests', async () => {
    const result = await forwardingHandlers().live_status!({})
    const reply = textOf(result)
    expect(result.isError).toBeUndefined()
    expect(reply).toContain(CHOOSE_LIVE_DASHBOARD)
    expect(reply).toContain(`"port":${port}`)
    expect(reply).toContain(`"port":${otherPort}`)
    expect(reply).toContain('"framework":"pytest"')
    expect(reply).toContain('test_checkout')
    expect(reply).toContain('spec logs in')
    expect(reply).not.toContain('"items"')
  })

  it('answers from the picked one, and switches when asked', async () => {
    const handlers = forwardingHandlers()
    await handlers.live_select!({ port })
    expect(textOf(await handlers.live_status!({}))).toContain(FAILED)
    await handlers.live_select!({ port: otherPort })
    const listed = textOf(await handlers.live_dashboards!({}))
    const choices = JSON.parse(
      /<trace-data-\w+>([\s\S]*)<\/trace-data-/.exec(listed)![1]!
    ) as { port: number; selected: boolean }[]
    expect(choices.map((c) => [c.port, c.selected])).toEqual([
      [otherPort, true],
      [port, false]
    ])
    await expect(handlers.live_select!({ port: 9 })).rejects.toThrow(
      new RegExp(`Running: .*${port}`)
    )
  })

  it("sends a trace's calls to the dashboard that opened it, whichever is picked now", async () => {
    const handlers = forwardingHandlers()
    await handlers.live_select!({ port })
    const opened = textOf(await handlers.live_open!({ uid: FAILED }))
    const trace = /"trace":"(t-[0-9a-f]+)"/.exec(opened)![1]
    await handlers.live_select!({ port: otherPort })
    expect(opened).toMatch(/"failure":\{.*no such element #login/s)
    const errors = await handlers.trace_errors!({ trace })
    expect(errors.isError).toBeUndefined()
    expect(textOf(errors)).toContain('no such element #login')
  })

  // Regression: half of a small budget was less than a summary accepts.
  it('opens a run within the smallest budget, without the failure beside its summary', async () => {
    const handlers = forwardingHandlers()
    await handlers.live_select!({ port })
    const opened = textOf(
      await handlers.live_open!({ uid: FAILED, maxChars: 1000 })
    )
    expect(opened).toContain('"summary":')
    expect(opened).not.toContain('"failure":')
  })

  it('says when the picked one closed and answers from the one left', async () => {
    const handlers = forwardingHandlers()
    await handlers.live_select!({ port: otherPort })
    fs.rmSync(path.join(home, '.wdio-devtools', 'live', `${otherPort}.json`))
    const reply = textOf(await handlers.live_status!({}))
    expect(reply).toContain(`The dashboard on port ${otherPort} has closed`)
    expect(reply).toContain(FAILED)
  })
})
