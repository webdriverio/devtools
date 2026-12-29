import { afterEach, describe, expect, it, vi } from 'vitest'
import createNightwatchDevTools, {
  NightwatchDevToolsPlugin
} from '../src/index.js'
import { SessionCapturer } from '../src/session.js'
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
      'before',
      'after'
    ])
    const plugins = seen.map(([, plugin]) => plugin)
    expect(new Set(plugins.slice(0, 3)).size).toBe(1)
    expect(new Set(plugins.slice(3)).size).toBe(1)
    expect(plugins[0]).not.toBe(plugins[3])
  })

  // Regression: each file added its own listeners and output hooks, and those of the files before it stayed.
  it("ends a file's capture of the console, and has the hub's listeners serve the next one", async () => {
    const log = console.log
    const capturers: SessionCapturer[] = []
    vi.spyOn(NightwatchDevToolsPlugin.prototype, 'before').mockImplementation(
      async function (this: object) {
        const capturer = new SessionCapturer({})
        capturers.push(capturer)
        Object.assign(this, { sessionCapturer: capturer })
      }
    )
    vi.spyOn(NightwatchDevToolsPlugin.prototype, 'after').mockResolvedValue()
    const heard: ((args: unknown) => void)[] = []
    const globals = createNightwatchDevTools({ mode: 'trace' })
    globals.registerEventHandlers({
      runner: 'mocha',
      on: (_event: string, listener: (args: unknown) => void) =>
        heard.push(listener)
    } as unknown as NightwatchEventHub)
    for (let file = 0; file < 2; file++) {
      await globals.beforeChildProcess()
      await globals.afterChildProcess()
    }

    expect(heard).toHaveLength(2)
    const told = capturers.map((capturer) =>
      vi.spyOn(capturer, 'sendUpstream').mockImplementation(() => {})
    )
    heard[0]!({ metadata: { sessionId: 's1', sessionCapabilities: {} } })
    expect(told.map((spy) => spy.mock.calls.length)).toEqual([0, 1])

    capturers[1]!.cleanup()
    expect(console.log).toBe(log)
  })
})
