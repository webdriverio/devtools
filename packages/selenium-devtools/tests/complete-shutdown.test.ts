import type * as core from '@wdio/devtools-core'
import { closeDashboardWindow } from '@wdio/devtools-core'
import type * as childProcess from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { openDashboard } from '../src/helpers/dashboardLauncher.js'
import {
  gracefulShutdown,
  registerProcessHooks,
  type ProcessHookPlugin
} from '../src/helpers/processHooks.js'
import {
  completeShutdown,
  onSessionEnd,
  type SessionLifecycleCtx
} from '../src/session-lifecycle.js'

vi.mock('@wdio/devtools-core', async (importOriginal) => ({
  ...(await importOriginal<typeof core>()),
  closeDashboardWindow: vi.fn(),
  findChromeBinary: () => '/chrome'
}))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof childProcess>()),
  spawn: () => ({ unref: vi.fn(), on: vi.fn() })
}))

const ctx = (mode: string) =>
  ({
    options: { mode, port: 3000, openUi: true },
    artifacts: [],
    specRanges: [],
    traceFlushes: [],
    snapshotCaptures: [],
    setFinalized: vi.fn()
  }) as unknown as SessionLifecycleCtx

const plugin: ProcessHookPlugin = {
  isReuse: false,
  clearKeepAlive: vi.fn(),
  onSessionEnd: vi.fn(async () => {})
}

let exitCode: typeof process.exitCode
beforeEach(() => {
  exitCode = process.exitCode
  vi.mocked(closeDashboardWindow).mockClear()
})
afterEach(() => {
  process.exitCode = exitCode
  vi.restoreAllMocks()
})

const exitSpy = () =>
  vi.spyOn(process, 'exit').mockReturnValue(undefined as never)

describe('a run that opened no dashboard', () => {
  // Regression: a trace run ended every dashboard on the default port, another run's live one included.
  it("leaves another run's dashboard open", async () => {
    exitSpy()
    await onSessionEnd(ctx('trace'))
    await gracefulShutdown(plugin, 130)
    await completeShutdown(ctx('live'), Date.now())
    expect(closeDashboardWindow).not.toHaveBeenCalled()
  })
})

describe('a run whose dashboard was closed', () => {
  // Regression: on macOS a closed dashboard left its Chrome running without a window, one per run.
  it('ends the Chrome it opened, and only that one', async () => {
    exitSpy()
    openDashboard('localhost', 3000)
    await completeShutdown(ctx('live'), Date.now())
    expect(closeDashboardWindow).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(
        new RegExp(`^selenium-devtools-ui-3000-${process.pid}-\\d+$`)
      )
    )
  })

  // Regression: a failed Cucumber run ended with 0, because Cucumber leaves its result in `process.exitCode`.
  it.each([
    [undefined, 0],
    [1, 1]
  ])('keeps the result its runner left: %s', async (result, code) => {
    const exit = exitSpy()
    process.exitCode = result
    await completeShutdown(ctx('live'), Date.now())
    expect(exit).toHaveBeenCalledWith(code)
  })
})

describe('a parallel worker its runner ends', () => {
  // Regression: Vitest ends its workers with SIGTERM, which closed the dashboard of the whole run.
  it("leaves the run's dashboard open", async () => {
    const exit = exitSpy()
    const on = vi.spyOn(process, 'on').mockReturnThis()
    registerProcessHooks(plugin)
    const terminate = on.mock.calls.find(([event]) => event === 'SIGTERM')![1]
    openDashboard('localhost', 3000)
    vi.stubEnv('VITEST_POOL_ID', '1')
    terminate()
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(143))
    expect(closeDashboardWindow).not.toHaveBeenCalled()

    vi.unstubAllEnvs()
    await gracefulShutdown(plugin, 130)
    expect(closeDashboardWindow).toHaveBeenCalledOnce()
  })
})
