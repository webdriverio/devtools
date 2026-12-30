import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RunnerHookCallbacks } from '../src/types.js'

const MOCHA_GLOBALS = [
  'beforeEach',
  'afterEach',
  'before',
  'after',
  'it',
  'describe'
]

function callbacks(): RunnerHookCallbacks {
  return {
    onTestStart: vi.fn(),
    onTestEnd: vi.fn(async () => {}),
    onScenarioStart: vi.fn(),
    onScenarioEnd: vi.fn(async () => {}),
    onTestRunComplete: vi.fn()
  }
}

// The runner's own globals are swapped out so detection sees only what a test installs.
const g = globalThis as Record<string, unknown>
const saved = new Map<string, unknown>()
beforeEach(() => {
  for (const name of [...MOCHA_GLOBALS, 'expect']) {
    saved.set(name, g[name])
    delete g[name]
  }
})
afterEach(() => {
  vi.unstubAllEnvs()
  for (const [name, value] of saved) {
    g[name] = value
  }
  vi.resetModules()
})

describe('mocha root hooks', () => {
  it('tells how many tests each file of the run holds, unless a filter leaves some out', async () => {
    // This test runs in a Vitest worker, which would read as one of the runner's.
    vi.stubEnv('VITEST_POOL_ID', '')
    const { claimMochaRootHooks } = await import('../src/runnerHooks.js')
    const onRunStart = vi.fn()
    const hooks = claimMochaRootHooks({ ...callbacks(), onRunStart })
    const tests = ['/a.js', '/a.js', '/b.js'].map((file) => ({ file }))
    const root = { eachTest: (fn: (test: object) => void) => tests.forEach(fn) }
    hooks.beforeAll.call({ test: { parent: root } })
    expect(onRunStart).toHaveBeenCalledWith({
      files: { '/a.js': 2, '/b.js': 1 }
    })

    process.argv.push('--grep=login')
    try {
      hooks.beforeAll.call({ test: { parent: root } })
    } finally {
      process.argv.pop()
    }
    expect(onRunStart).toHaveBeenCalledTimes(1)
  })

  it('leaves each process of a parallel Run all its share of the suites, and tests in no suite to the first', async () => {
    const { claimMochaRootHooks } = await import('../src/runnerHooks.js')
    const hooks = claimMochaRootHooks(callbacks())
    const names = ['a', 'b', 'c', 'd', 'e']
    const runIn = (share: string) => {
      vi.stubEnv('DEVTOOLS_RUN_SHARE', share)
      const root = {
        suites: names.map((title) => ({ title })),
        tests: [{ title: 'loose' }]
      }
      hooks.beforeAll.call({ test: { parent: root } })
      return [...root.suites, ...root.tests].map(({ title }) => title)
    }
    expect(runIn('1/2')).toEqual(['a', 'c', 'e', 'loose'])
    expect(runIn('2/2')).toEqual(['b', 'd'])
    expect(runIn('')).toEqual([...names, 'loose'])
  })

  it('starts the first test even when it runs before the mocha globals were polled', async () => {
    // Under `--require` the plugin loads before mocha publishes its globals.
    const { claimMochaRootHooks, tryRegisterRunnerHooks } =
      await import('../src/runnerHooks.js')
    const cb = callbacks()
    expect(tryRegisterRunnerHooks(cb)).toBe(false)

    // Mocha reads `mochaHooks` before loading a spec, so nothing is left to a poll.
    const hooks = claimMochaRootHooks(cb)
    hooks.beforeAll()
    hooks.beforeEach.call({
      currentTest: { title: 'first', file: '/spec.js', parent: { title: '' } }
    })
    expect(cb.onTestStart).toHaveBeenCalledWith(
      'first',
      '/spec.js',
      '/spec.js:0',
      undefined,
      undefined,
      undefined,
      undefined
    )

    // The globals appearing later must not register a second set of hooks.
    for (const name of MOCHA_GLOBALS) {
      g[name] = vi.fn()
    }
    expect(tryRegisterRunnerHooks(cb)).toBe('mocha')
    expect(g.beforeEach).not.toHaveBeenCalled()
    expect(g.afterEach).not.toHaveBeenCalled()
  })

  it('holds the run open until the trace is written, past mocha’s own hook limit', async () => {
    const { claimMochaRootHooks } = await import('../src/runnerHooks.js')
    let written = false
    const cb = callbacks()
    cb.onTestRunComplete = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      written = true
    }
    const timeout = vi.fn()

    await claimMochaRootHooks(cb).afterAll.call({ timeout })

    expect(written).toBe(true)
    expect(timeout).toHaveBeenCalledWith(120_000)
  })

  it('names the outermost describe as the suite of a test in a nested one', async () => {
    const { buildMochaRootHooks } = await import('../src/runnerHooks/mocha.js')
    const cb = callbacks()
    const outer = { title: 'Checkout', parent: { title: '' } }
    buildMochaRootHooks(cb).beforeEach.call({
      currentTest: {
        title: 'pays',
        fullTitle: () => 'Checkout with a card pays',
        file: '/spec.js',
        parent: { title: 'with a card', parent: outer }
      }
    })
    expect(cb.onTestStart).toHaveBeenCalledWith(
      'pays',
      '/spec.js',
      '/spec.js:0',
      'Checkout',
      '/spec.js:0',
      undefined,
      'Checkout with a card pays'
    )
  })

  it('is what the package entry hands mocha under --require', async () => {
    const entry = await import('../src/index.js')
    const hooks = entry.mochaHooks()
    expect(Object.keys(hooks).sort()).toEqual([
      'afterAll',
      'afterEach',
      'beforeAll',
      'beforeEach'
    ])
  })

  it('still registers through the globals when mocha never reads mochaHooks', async () => {
    const { tryRegisterRunnerHooks } = await import('../src/runnerHooks.js')
    for (const name of MOCHA_GLOBALS) {
      g[name] = vi.fn()
    }
    expect(tryRegisterRunnerHooks(callbacks())).toBe('mocha')
    expect(g.beforeEach).toHaveBeenCalledTimes(1)
    expect(g.afterEach).toHaveBeenCalledTimes(1)
  })
})

describe('mocha attempt state', () => {
  async function mochaAfterEach(test: Record<string, unknown>) {
    const { claimMochaRootHooks } = await import('../src/runnerHooks.js')
    const cb = callbacks()
    const hooks = claimMochaRootHooks(cb)
    await hooks.afterEach.call({ currentTest: test })
    return cb
  }

  it('reports an attempt mocha will retry as failed', async () => {
    const cb = await mochaAfterEach({
      title: 'flaky',
      state: undefined,
      _retries: 2,
      _currentRetry: 0
    })
    expect(vi.mocked(cb.onTestEnd).mock.calls[0]?.[0]).toBe('failed')
  })

  it('does not force the final allowed attempt to failed', async () => {
    const cb = await mochaAfterEach({
      title: 'flaky',
      state: undefined,
      _retries: 2,
      _currentRetry: 2
    })
    expect(vi.mocked(cb.onTestEnd).mock.calls[0]?.[0]).toBe('passed')
  })

  it('keeps a first-attempt pass passed when retries are configured', async () => {
    const cb = await mochaAfterEach({
      title: 'stable',
      state: 'passed',
      _retries: 2,
      _currentRetry: 0
    })
    expect(vi.mocked(cb.onTestEnd).mock.calls[0]?.[0]).toBe('passed')
  })

  it('passes the failure message to onTestEnd', async () => {
    const cb = await mochaAfterEach({
      title: 'boom',
      state: 'failed',
      err: { message: 'expected 1 to equal 2' }
    })
    expect(cb.onTestEnd).toHaveBeenCalledWith('failed', 'expected 1 to equal 2')
  })
})
