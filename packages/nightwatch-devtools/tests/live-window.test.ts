import { describe, expect, it, vi } from 'vitest'
import * as lifecycle from '../src/run-lifecycle.js'
import { NightwatchDevToolsPlugin } from '../src/index.js'

vi.mock('@wdio/devtools-backend', () => ({
  announceRunPlan: vi.fn(),
  start: vi.fn(async () => ({ port: 39418 })),
  stop: vi.fn()
}))

vi.mock('../src/run-lifecycle.js', async (importOriginal) => ({
  ...(await importOriginal<typeof lifecycle>()),
  openDashboardWindow: vi.fn((ctx: lifecycle.RunLifecycleCtx) => {
    ctx.dashboard = {} as lifecycle.DashboardWindow
  }),
  waitForDashboardClose: vi.fn(async () => {})
}))

describe('a live run that ends before the dashboard has loaded', () => {
  // Regression: after() read the missing window as a rerun and never waited for the dashboard to close.
  it('still waits for the dashboard window to close', async () => {
    delete process.env.DEVTOOLS_APP_REUSE
    const plugin = new NightwatchDevToolsPlugin({ mode: 'live', port: 39418 })
    await plugin.before()
    await plugin.after()
    expect(lifecycle.waitForDashboardClose).toHaveBeenCalledTimes(1)
  })
})
