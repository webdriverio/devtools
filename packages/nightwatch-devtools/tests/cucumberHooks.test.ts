import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  PLUGIN_GLOBAL_KEY,
  PLUGIN_GLOBALS_KEY
} from '../src/plugin-global-key.js'

const scope = globalThis as Record<string, unknown>

type Hook = (this: unknown, arg: unknown) => Promise<void>

/** Loads the support file the way Cucumber does: as CommonJS, registering its hooks with the project's own Cucumber. */
function loadHooks() {
  const file = new URL('../src/helpers/cucumberHooks.cts', import.meta.url)
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  })
  const before: Hook[] = []
  const afterAll: (() => Promise<void>)[] = []
  const cucumber = {
    Before: (_: unknown, hook: Hook) => before.push(hook),
    After: vi.fn(),
    BeforeStep: vi.fn(),
    AfterStep: vi.fn(),
    AfterAll: (hook: () => Promise<void>) => afterAll.push(hook)
  }
  const load = (name: string) =>
    name === '@cucumber/cucumber'
      ? cucumber
      : { PLUGIN_GLOBAL_KEY, PLUGIN_GLOBALS_KEY }
  new Function('require', 'exports', outputText)(load, {})
  return {
    scenario: () =>
      before[0]!.call({ browser: {} }, { pickle: { name: 'logs in' } }),
    end: () => afterAll[0]!()
  }
}

function fakeGlobals(plugin: object) {
  return {
    beforeChildProcess: vi.fn(async () => {
      scope[PLUGIN_GLOBAL_KEY] = plugin
    }),
    afterChildProcess: vi.fn(async () => {})
  }
}

describe('the Cucumber support hooks', () => {
  afterEach(() => {
    delete scope[PLUGIN_GLOBAL_KEY]
    delete scope[PLUGIN_GLOBALS_KEY]
  })

  // Regression: a `--parallel` worker calls none of the plugin's own hooks, so its scenarios left no trace.
  it('start the plugin once in a parallel worker and end it with the worker', async () => {
    const plugin = { cucumberBefore: vi.fn() }
    const globals = fakeGlobals(plugin)
    scope[PLUGIN_GLOBALS_KEY] = globals
    const hooks = loadHooks()
    await hooks.scenario()
    await hooks.scenario()
    expect(globals.beforeChildProcess).toHaveBeenCalledTimes(1)
    expect(plugin.cucumberBefore).toHaveBeenCalledTimes(2)
    await hooks.end()
    expect(globals.afterChildProcess).toHaveBeenCalledTimes(1)
  })

  it('leave a plugin Nightwatch started to Nightwatch', async () => {
    const plugin = { cucumberBefore: vi.fn() }
    const globals = fakeGlobals(plugin)
    scope[PLUGIN_GLOBAL_KEY] = plugin
    scope[PLUGIN_GLOBALS_KEY] = globals
    const hooks = loadHooks()
    await hooks.scenario()
    await hooks.end()
    expect(plugin.cucumberBefore).toHaveBeenCalledTimes(1)
    expect(globals.beforeChildProcess).not.toHaveBeenCalled()
    expect(globals.afterChildProcess).not.toHaveBeenCalled()
  })
})
