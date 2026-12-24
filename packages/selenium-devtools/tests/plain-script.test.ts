import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { Socket } from 'node:net'

import { RetryTracker } from '@wdio/devtools-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'

import {
  registerProcessHooks,
  type ProcessHookPlugin
} from '../src/helpers/processHooks.js'
import { SuiteManager } from '../src/helpers/suiteManager.js'
import { isRunnerless } from '../src/helpers/runtime.js'
import { TestReporter } from '../src/reporter.js'
import { SessionCapturer } from '../src/session.js'
import { onDriverEnd, onSessionEnd } from '../src/session-lifecycle.js'
import {
  ensureRunnerlessTracking,
  type TestManagementCtx
} from '../src/test-management.js'
import type { DetectedRunner, SuiteStats } from '../src/types.js'
import { plainScriptCtx } from './fixtures/plain-script-ctx.js'

function makeCtx(): TestManagementCtx {
  const testReporter = new TestReporter(vi.fn())
  return {
    retryTracker: new RetryTracker(),
    testReporter,
    sessionCapturer: undefined,
    suiteManager: new SuiteManager(testReporter),
    testManager: undefined,
    testFilePath: undefined,
    pendingTestActions: [],
    pendingScenario: null
  }
}

describe('a plain script that never calls startTest', () => {
  // Regression: only a start call created the TestManager, so a plain script dropped every command.
  it.each<DetectedRunner>(['unknown', 'node'])(
    'gets a session test under runner %s',
    (runner) => {
      const ctx = makeCtx()
      ensureRunnerlessTracking(ctx, runner)
      expect(ctx.testManager?.getOrEnsureTest()?.title).toBe('Selenium Session')
    }
  )

  it.each<DetectedRunner>(['mocha', 'jest', 'cucumber'])(
    'leaves %s to declare its own test boundaries',
    (runner) => {
      const ctx = makeCtx()
      ensureRunnerlessTracking(ctx, runner)
      expect(ctx.testManager).toBeUndefined()
      expect(isRunnerless(runner)).toBe(false)
    }
  )
})

const servers: Array<() => Promise<void>> = []

/** A backend that records, in order, every message the worker sends and when it closed. */
async function backend(events: string[] = []): Promise<number> {
  const server = createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', (socket) => {
    socket.on('message', (raw) => events.push(String(raw)))
    socket.on('close', () => events.push('close'))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  servers.push(async () => {
    for (const c of wss.clients) {
      c.terminate()
    }
    wss.close()
    await new Promise((r) => server.close(r))
  })
  return (server.address() as AddressInfo).port
}

describe('the worker socket', () => {
  afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(servers.splice(0).map((close) => close()))
  })

  // Regression: a ref'd socket kept `beforeExit` from firing, so a finished plain script hung.
  it('does not hold the process open, but holds it while closing', async () => {
    const unref = vi.spyOn(Socket.prototype, 'unref')
    const ref = vi.spyOn(Socket.prototype, 'ref')
    const capturer = new SessionCapturer({
      hostname: '127.0.0.1',
      port: await backend()
    })
    await capturer.waitForConnection(2000)
    expect(unref).toHaveBeenCalled()

    await capturer.closeWebSocket()
    expect(ref).toHaveBeenCalled()
    capturer.cleanup()
  })

  // Regression: only the first attempt's socket was unref'd, so one that opened on a retry held the process.
  it('does not hold the process open with a socket that opened on a retry', async () => {
    const unref = vi.spyOn(Socket.prototype, 'unref')
    const probe = createServer()
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r))
    const port = (probe.address() as AddressInfo).port
    await new Promise((r) => probe.close(r))

    const capturer = new SessionCapturer({ hostname: '127.0.0.1', port })
    await new Promise((r) => setTimeout(r, 50))
    const wss = new WebSocketServer({ port, host: '127.0.0.1' })
    servers.push(async () => {
      wss.clients.forEach((c) => c.terminate())
      await new Promise((r) => wss.close(r))
    })

    expect(await capturer.waitForConnection(3000)).toBe(true)
    const unrefed = unref.mock.contexts as Socket[]
    expect(unrefed.some((socket) => socket.remotePort === port)).toBe(true)
    await capturer.closeWebSocket()
    capturer.cleanup()
  })
})

const PROCESS_EVENTS = ['exit', 'beforeExit', 'SIGINT', 'SIGTERM'] as const

/** Registers the hooks and hands back the beforeExit listener they added; afterEach removes all of them. */
function installProcessHooks(
  plugin: ProcessHookPlugin,
  installed: Array<[string, (...a: unknown[]) => void]>
): () => void {
  const before = new Map(
    PROCESS_EVENTS.map((e) => [e, new Set(process.listeners(e))])
  )
  registerProcessHooks(plugin)
  for (const e of PROCESS_EVENTS) {
    for (const l of process.listeners(e)) {
      if (!before.get(e)!.has(l)) {
        installed.push([e, l as (...a: unknown[]) => void])
      }
    }
  }
  return installed.find(([e]) => e === 'beforeExit')![1] as () => void
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

describe('the beforeExit hook', () => {
  const installed: Array<[string, (...a: unknown[]) => void]> = []
  afterEach(() => {
    for (const [event, listener] of installed.splice(0)) {
      process.removeListener(event, listener)
    }
  })

  function fakePlugin(sessionEnd: Promise<void>) {
    const closeWebSocket = vi.fn(async () => {})
    const plugin: ProcessHookPlugin = {
      isReuse: false,
      sessionCapturer: { closeWebSocket, cleanup: vi.fn() },
      clearKeepAlive: vi.fn(),
      onSessionEnd: vi.fn(() => sessionEnd)
    }
    return { plugin, closeWebSocket }
  }

  // Regression: the close ran beside onSessionEnd, so the final suites update could miss the socket.
  it('closes the socket only once onSessionEnd has settled', async () => {
    const sessionEnd = deferred()
    const { plugin, closeWebSocket } = fakePlugin(sessionEnd.promise)
    const beforeExit = installProcessHooks(plugin, installed)

    beforeExit()
    await new Promise((r) => setImmediate(r))
    expect(closeWebSocket).not.toHaveBeenCalled()

    sessionEnd.resolve()
    await vi.waitFor(() => expect(closeWebSocket).toHaveBeenCalledTimes(1))
  })

  // Node re-emits beforeExit after the work the handler schedules; unguarded it would run forever.
  it('runs once however often Node emits it', async () => {
    const { plugin, closeWebSocket } = fakePlugin(Promise.resolve())
    const beforeExit = installProcessHooks(plugin, installed)

    beforeExit()
    await vi.waitFor(() => expect(closeWebSocket).toHaveBeenCalledTimes(1))
    beforeExit()
    beforeExit()
    await new Promise((r) => setImmediate(r))

    expect(plugin.onSessionEnd).toHaveBeenCalledTimes(1)
    expect(closeWebSocket).toHaveBeenCalledTimes(1)
  })
})

describe('Ctrl-C', () => {
  const installed: Array<[string, (...a: unknown[]) => void]> = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const [event, listener] of installed.splice(0)) {
      process.removeListener(event, listener)
    }
  })

  // Regression: closing the finished run's dashboard this way ended a passing run as a failure, then a failed Cucumber run as a pass.
  it.each([
    [true, undefined, 0],
    [true, 1, 1],
    [false, undefined, 130]
  ])(
    'with the finished run waiting for its dashboard: %s, and its result %s, exits with %i',
    async (waiting, result, code) => {
      const before = process.exitCode
      process.exitCode = result
      const exit = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never)
      installProcessHooks(
        {
          isReuse: true,
          isWaitingForClose: () => waiting,
          clearKeepAlive: () => (waiting = false),
          onSessionEnd: vi.fn(async () => {})
        },
        installed
      )

      const interrupt = installed.find(([event]) => event === 'SIGINT')![1]
      interrupt()
      interrupt()

      await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(2))
      process.exitCode = before
      expect(exit.mock.calls).toEqual([[code], [code]])
    }
  )
})

describe("a plain script's end", () => {
  const capturers: SessionCapturer[] = []
  const installed: Array<[string, (...a: unknown[]) => void]> = []
  afterEach(async () => {
    for (const [event, listener] of installed.splice(0)) {
      process.removeListener(event, listener)
    }
    for (const c of capturers.splice(0)) {
      await c.closeWebSocket()
      c.cleanup()
    }
    await Promise.all(servers.splice(0).map((close) => close()))
  })

  async function lifecycle(port?: number) {
    const capturer = new SessionCapturer(
      port === undefined ? {} : { hostname: '127.0.0.1', port }
    )
    capturers.push(capturer)
    if (port !== undefined) {
      await capturer.waitForConnection(2000)
    }
    const ctx = plainScriptCtx(capturer)
    const root = () => ctx.suiteManager!.getRootSuite()!
    return { ctx, capturer, root }
  }

  // Regression: the session test and its root suite stayed `running` with `end: null`.
  it('closes the session test and its suite, and sends that before the socket closes', async () => {
    const events: string[] = []
    const { ctx, capturer, root } = await lifecycle(await backend(events))
    const test = ctx.testManager!.getOrEnsureTest()!
    await onDriverEnd(ctx)
    expect(test.end).toBeFalsy()

    const beforeExit = installProcessHooks(
      {
        isReuse: false,
        sessionCapturer: capturer,
        clearKeepAlive: vi.fn(),
        onSessionEnd: () => onSessionEnd(ctx)
      },
      installed
    )
    beforeExit()
    await vi.waitFor(() => expect(events.at(-1)).toBe('close'))

    expect(test.state).toBe('passed')
    expect(test.end).toBeTruthy()
    expect(root().end).toBeTruthy()
    expect(root().state).toBe('passed')
    const sent = lastSentRoot(events, root().uid)
    expect(sent.end).toBeTruthy()
    expect(sent.tests).toMatchObject([{ uid: test.uid, state: 'passed' }])
  })

  // One script is one test: a second driver must neither open a second test nor reuse a closed one's uid.
  it('keeps one session test across drivers built one after another', async () => {
    const { ctx, root } = await lifecycle()
    const first = ctx.testManager!.getOrEnsureTest()
    await onDriverEnd(ctx)
    const second = ctx.testManager!.getOrEnsureTest()
    await onDriverEnd(ctx)
    await onSessionEnd(ctx)

    expect(second).toBe(first)
    expect(ctx.testManager!.getOrEnsureTest()).toBeNull()
    expect(root().tests).toHaveLength(1)
    expect(root().end).toBeTruthy()
  })

  it("leaves a test the script started to the script's own endTest", async () => {
    const { ctx, root } = await lifecycle()
    const test = ctx.testManager!.startMarkedTest('checkout')
    await onDriverEnd(ctx)
    ctx.testManager!.endCurrent('failed')
    await onSessionEnd(ctx)

    expect(test.state).toBe('failed')
    expect(root().tests).toEqual([test])
    expect(root().state).toBe('failed')
  })
})

/** The root suite as the last `suites` message before the socket closed reported it. */
function lastSentRoot(events: string[], rootUid?: string): SuiteStats {
  expect(events.at(-1)).toBe('close')
  const suites = events
    .slice(0, -1)
    .map((e) => JSON.parse(e) as { scope: string; data: unknown })
    .filter((m) => m.scope === 'suites')
  const last = suites.at(-1)!.data as Array<Record<string, SuiteStats>>
  const entry = rootUid ? last.find((s) => s[rootUid]) : last[0]
  return Object.values(entry!)[0]
}

const REPO_ROOT = new URL('../../..', import.meta.url)
const CHILD = new URL('./fixtures/plain-script-exit.ts', import.meta.url)
const CHILD_EXIT_TIMEOUT_MS = 10_000

describe('a plain script that exits on its own', () => {
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((close) => close()))
  })

  // Regression: beforeExit closed the socket beside onSessionEnd, so the update that ends the run never reached it.
  it(
    'sends the closed run before the socket closes, and exits',
    async () => {
      const events: string[] = []
      const port = await backend(events)
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', fileURLToPath(CHILD)],
        {
          cwd: fileURLToPath(REPO_ROOT),
          env: { ...process.env, PLAIN_SCRIPT_BACKEND_PORT: String(port) },
          stdio: ['ignore', 'ignore', 'pipe']
        }
      )
      let stderr = ''
      child.stderr.on('data', (d) => (stderr += String(d)))
      const code = await new Promise<number | null>((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          reject(new Error(`child did not exit in time\n${stderr}`))
        }, CHILD_EXIT_TIMEOUT_MS)
        child.on('exit', (c) => {
          clearTimeout(timer)
          resolve(c)
        })
      })

      expect(code, stderr).toBe(0)
      await vi.waitFor(() => expect(events.at(-1)).toBe('close'))
      const root = lastSentRoot(events)
      expect(root.end).toBeTruthy()
      expect(root.state).toBe('passed')
      expect(root.tests).toMatchObject([
        { title: 'Selenium Session', state: 'passed', end: expect.anything() }
      ])
    },
    CHILD_EXIT_TIMEOUT_MS + 5_000
  )
})
