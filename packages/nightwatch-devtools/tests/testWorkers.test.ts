import { afterEach, describe, expect, it, vi } from 'vitest'
import createNightwatchDevTools, {
  NightwatchDevToolsPlugin
} from '../src/index.js'
import type { NightwatchEventHub } from '../src/types.js'

describe('the globals in a `test_workers` process', () => {
  afterEach(() => vi.restoreAllMocks())

  // Regression: a worker runs neither `before` nor `after`, so it wrote no trace and its rows never reached the dashboard.
  it('sets up and ends capture around the file, afresh for each one a thread is given', async () => {
    const seen: [string, unknown][] = []
    const spy = (name: 'before' | 'after' | 'registerEventHandlers') =>
      vi
        .spyOn(NightwatchDevToolsPlugin.prototype, name)
        .mockImplementation(function (this: unknown) {
          seen.push([name, this])
          return undefined as never
        })
    spy('before')
    spy('after')
    spy('registerEventHandlers')

    const globals = createNightwatchDevTools({ mode: 'trace' })
    globals.registerEventHandlers({} as NightwatchEventHub)
    for (let file = 0; file < 2; file++) {
      await globals.beforeChildProcess()
      await globals.afterChildProcess()
    }

    expect(seen.map(([name]) => name)).toEqual([
      'registerEventHandlers',
      'before',
      'after',
      'registerEventHandlers',
      'before',
      'after'
    ])
    const plugins = seen.map(([, plugin]) => plugin)
    expect(new Set(plugins.slice(0, 3)).size).toBe(1)
    expect(new Set(plugins.slice(3)).size).toBe(1)
    expect(plugins[0]).not.toBe(plugins[3])
  })
})
