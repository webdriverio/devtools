import { describe, expect, it, vi } from 'vitest'
import * as lifecycle from '../src/run-lifecycle.js'
import { NightwatchDevToolsPlugin } from '../src/index.js'

vi.mock('@wdio/devtools-backend', () => ({
  start: vi.fn(async () => ({ port: 39418 })),
  stop: vi.fn()
}))

vi.mock('../src/run-lifecycle.js', async (importOriginal) => ({
  ...(await importOriginal<typeof lifecycle>()),
  // A window that is still opening when the run ends, as on a run shorter than Chrome's launch.
  openDevtoolsBrowser: vi.fn(async (ctx: lifecycle.RunLifecycleCtx) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    ctx.devtoolsBrowser = {} as WebdriverIO.Browser
  }),
  waitForDevtoolsBrowserClose: vi.fn(async () => {})
}))

describe('a live run that ends before the dashboard window opens', () => {
  // Regression: after() read the missing window as a rerun and never waited for the dashboard to close.
  it(
    'still waits for the dashboard window to close',
    { timeout: 10000 },
    async () => {
      delete process.env.DEVTOOLS_APP_REUSE
      const plugin = new NightwatchDevToolsPlugin({ mode: 'live', port: 39418 })
      await plugin.before()
      await plugin.after()
      expect(lifecycle.waitForDevtoolsBrowserClose).toHaveBeenCalledTimes(1)
    }
  )
})
