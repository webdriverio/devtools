import { describe, it, expect, vi, beforeEach } from 'vitest'
import logger from '@wdio/logger'
import type { ServiceOptions } from '../src/types.js'
import type * as DevtoolsCore from '@wdio/devtools-core'
import { deterministicUid } from '@wdio/devtools-core'
import { HooksInFlight } from '../src/command-stack.js'
import type { TestReporter } from '../src/reporter.js'
import type { RunnerStats } from '@wdio/reporter'
import type { TestMetadataEntry, TestMetadataMap } from '@wdio/devtools-shared'
import {
  cucumberScenarioUid,
  hookTestUid,
  resultToState,
  specFileAttemptOf,
  stampTestState,
  retriedTestUid
} from '../src/test-metadata.js'

// Captures the ctx handed to finalizeTraceExport so the test can inspect the
// state stamped onto testMetadata and the policy that flowed in.
const finalizeTraceExport = vi.fn().mockResolvedValue([])

vi.mock('stack-trace', () => ({ parse: () => [] }))

vi.mock('@wdio/logger', () => {
  const mockLogger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }
  const loggerFunc: any = vi.fn(() => mockLogger)
  loggerFunc.setLevel = vi.fn()
  return { default: loggerFunc }
})

const mockSessionCapturerInstance = {
  pageResourceStore: {
    configure: vi.fn(),
    settle: vi.fn().mockResolvedValue(undefined)
  },
  afterCommand: vi.fn(),
  sendUpstream: vi.fn(),
  mergeMetadata: vi.fn(),
  injectScript: vi.fn().mockResolvedValue(undefined),
  captureTrace: vi.fn().mockResolvedValue(undefined),
  settleBackground: vi.fn(),
  pageLoaded: vi.fn(async () => {}),
  captureAssertCommand: vi.fn(),
  failLastAction: vi.fn(),
  resetLastSelector: vi.fn(),
  resetRetryTracker: vi.fn(),
  removePreload: vi.fn().mockResolvedValue(undefined),
  cleanup: vi.fn(),
  commandsLog: [] as unknown[],
  sources: new Map(),
  mutations: [],
  traceLogs: [],
  consoleLogs: [],
  networkRequests: [],
  metadata: { url: 'http://test.com', viewport: {} }
}

vi.mock('../src/session.js', () => ({
  SessionCapturer: vi.fn(function (this: unknown) {
    return mockSessionCapturerInstance
  })
}))

// Keep the after* hooks from touching a real browser/CDP.
vi.mock('../src/action-snapshot.js', () => ({
  captureActionSnapshot: vi.fn().mockResolvedValue(null),
  pushActionSnapshotAt: vi.fn().mockResolvedValue(undefined),
  settleAfterLastAction: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@wdio/devtools-core', async (importOriginal) => {
  const actual = await importOriginal<typeof DevtoolsCore>()
  return {
    ...actual,
    finalizeTraceExport: (ctx: unknown) => finalizeTraceExport(ctx)
  }
})

// Imported after the mocks are declared so the mocked core module is used.
const { default: DevToolsHookService } = await import('../src/index.js')

describe('test-metadata helpers', () => {
  it('resultToState maps a WDIO result to the canonical state', () => {
    expect(resultToState({ passed: true })).toBe('passed')
    expect(resultToState({ passed: false })).toBe('failed')
    expect(resultToState({ passed: false, skipped: true })).toBe('skipped')
    // skipped wins even if passed is somehow set alongside it.
    expect(resultToState({ passed: true, skipped: true })).toBe('skipped')
  })

  it('hookTestUid keys on file+title, falling back to title alone', () => {
    const file = '/proj/specs/a.spec.ts'
    expect(hookTestUid({ file, title: 'renders' }, undefined)).toBe(
      deterministicUid(file, 'renders')
    )
    expect(hookTestUid({ title: 'renders' }, undefined)).toBe('renders')
  })

  it('cucumberScenarioUid separates outline rows sharing a name by astNodeIds', () => {
    const uri = '/proj/features/login.feature'
    const row1 = cucumberScenarioUid(uri, 'log in', ['node-1'])
    const row2 = cucumberScenarioUid(uri, 'log in', ['node-2'])
    // Distinct example rows → distinct uids (so they render as separate groups).
    expect(row1).not.toBe(row2)
    // A rerun of the same row → same uid (retry-coalescing stays intact).
    expect(cucumberScenarioUid(uri, 'log in', ['node-1'])).toBe(row1)
    // No astNodeIds → plain name-based uid.
    expect(cucumberScenarioUid(uri, 'log in')).toBe(
      deterministicUid(uri, 'log in')
    )
  })
})

describe('specFileAttemptOf', () => {
  it('reads the attempt of a first run as 0', () => {
    expect(specFileAttemptOf({ specFileAttempt: 0 })).toBe(0)
  })

  it('reads the attempt of a first rerun as 1', () => {
    expect(specFileAttemptOf({ specFileAttempt: 1 })).toBe(1)
  })

  it('derives the attempt from retry when specFileAttempt is absent', () => {
    expect(
      specFileAttemptOf({ retry: 1, config: { specFileRetries: 2 } })
    ).toBe(1)
    expect(specFileAttemptOf({})).toBe(0)
  })
})

describe('stampTestState', () => {
  it('reassigns the error on every stamp so a passing retry leaves none', () => {
    const metadata: TestMetadataMap = new Map([
      ['u', { title: 't', specFile: 's' }]
    ])
    stampTestState(
      metadata,
      'u',
      { passed: false, error: new Error('first') },
      0,
      10
    )
    stampTestState(metadata, 'u', { passed: true, duration: 5 }, 1, 20)
    const entry = metadata.get('u')
    expect(entry?.state).toBe('passed')
    expect(entry?.error).toBeUndefined()
    expect(entry?.durationMs).toBe(5)
    expect(entry?.endTime).toBe(20)
    expect(entry?.attempt).toBe(1)
  })

  it('records the message of a failed result and no-ops without an entry', () => {
    const metadata: TestMetadataMap = new Map([
      ['u', { title: 't', specFile: 's' }]
    ])
    stampTestState(
      metadata,
      'u',
      { passed: false, error: new Error('boom') },
      0,
      10
    )
    expect(metadata.get('u')?.error).toBe('boom')
    stampTestState(
      metadata,
      'missing',
      { passed: false, error: new Error('x') },
      0,
      10
    )
    expect(metadata.has('missing')).toBe(false)
  })
})

describe('retriedTestUid', () => {
  const file = '/proj/specs/login.spec.ts'
  const metadata = new Map([
    ['uid-a', { title: 'a logs in', specFile: file }],
    ['uid-b', { title: 'b logs in', specFile: file }],
    [
      'uid-other',
      { title: 'a logs in', specFile: '/proj/specs/other.spec.ts' }
    ],
    ['uid-a:step:1', { title: 'Given I log in', specFile: file }]
  ])
  const started = (uid: string) => !uid.includes(':step:')

  it('names a same-titled test by its suite and file', () => {
    const test = { title: 'logs in', parent: 'b', file }
    expect(retriedTestUid(metadata, started, test, 'uid-a')).toBe('uid-b')
  })

  it('falls back to the current test when nothing started matches (a Cucumber step)', () => {
    const step = { title: 'Given I log in', parent: '0', file }
    expect(retriedTestUid(metadata, started, step, 'uid-a')).toBe('uid-a')
  })

  it("never names another scenario from a Cucumber step's title", () => {
    const feature = '/proj/features/checkout.feature'
    const scenarios = new Map([
      ['uid-earlier', { title: 'Then checkout succeeds', specFile: feature }],
      ['uid-current', { title: 'Pay by card', specFile: feature }]
    ])
    const step = { title: 'Then checkout succeeds', parent: '1', file: feature }
    expect(retriedTestUid(scenarios, () => true, step, 'uid-current')).toBe(
      'uid-current'
    )
  })

  it('falls back when the title is ambiguous and no suite matches', () => {
    const test = { title: 'logs in', parent: 'c', file }
    expect(retriedTestUid(metadata, started, test, 'uid-b')).toBe('uid-b')
  })
})

describe('DevtoolsService - afterTest state stamping', () => {
  const file = '/proj/specs/login.spec.ts'
  const mockBrowser = {
    isBidi: true,
    sessionId: 'sess-1',
    scriptAddPreloadScript: vi.fn().mockResolvedValue(undefined),
    takeScreenshot: vi.fn().mockResolvedValue('shot'),
    execute: vi
      .fn()
      .mockResolvedValue({ width: 1, height: 1, offsetLeft: 0, offsetTop: 0 }),
    on: vi.fn(),
    emit: vi.fn(),
    addCommand: vi.fn(),
    options: { rootDir: '/proj' },
    capabilities: { browserName: 'chrome' }
  } as never

  beforeEach(() => {
    vi.clearAllMocks()
    finalizeTraceExport.mockResolvedValue([])
  })

  async function runTest(title: string, result: Record<string, unknown>) {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure'
    })
    await service.before({} as never, [], mockBrowser)
    service.beforeTest({ file, fullTitle: title })
    await service.afterTest({ file, fullTitle: title }, {}, result)
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      policy?: string
      testMetadata: Map<string, { state?: string }>
    }
    return ctx
  }

  describe('emitArtifactsManifest with otel', () => {
    const ignoredWarning =
      'emitArtifactsManifest: false is ignored because otel is set'
    const warn = () => logger('@wdio/devtools-service').warn

    async function exportEmitManifest(options: ServiceOptions) {
      const service = new DevToolsHookService(options)
      await service.before({} as never, [], mockBrowser as never)
      service.beforeTest({ file, fullTitle: 'manifest' })
      await service.afterTest(
        { file, fullTitle: 'manifest' },
        {},
        { passed: true }
      )
      await service.after()
      const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
        emitManifest: boolean
      }
      return ctx.emitManifest
    }

    it('warns and forces the manifest on in trace mode with otel', async () => {
      const emitManifest = await exportEmitManifest({
        mode: 'trace',
        otel: {},
        emitArtifactsManifest: false
      })
      expect(warn()).toHaveBeenCalledWith(ignoredWarning)
      expect(emitManifest).toBe(true)
    })

    it.each(['telemetry', 'live'] as const)(
      'does not warn with otel in %s mode',
      (mode) => {
        new DevToolsHookService({
          mode,
          otel: {},
          emitArtifactsManifest: false
        })
        expect(warn()).not.toHaveBeenCalledWith(ignoredWarning)
      }
    )

    it('follows emitArtifactsManifest without otel and does not warn', async () => {
      expect(
        await exportEmitManifest({
          mode: 'trace',
          emitArtifactsManifest: false
        })
      ).toBe(false)
      expect(
        await exportEmitManifest({ mode: 'trace', emitArtifactsManifest: true })
      ).toBe(true)
      expect(warn()).not.toHaveBeenCalledWith(ignoredWarning)
    })
  })

  it('stamps passed / failed / skipped from the WDIO result', async () => {
    const passed = await runTest('login works', { passed: true })
    expect(
      passed.testMetadata.get(deterministicUid(file, 'login works'))?.state
    ).toBe('passed')

    const failed = await runTest('login fails', {
      passed: false,
      error: new Error('boom')
    })
    expect(
      failed.testMetadata.get(deterministicUid(file, 'login fails'))?.state
    ).toBe('failed')

    const skipped = await runTest('login skipped', {
      passed: false,
      skipped: true
    })
    expect(
      skipped.testMetadata.get(deterministicUid(file, 'login skipped'))?.state
    ).toBe('skipped')
  })

  it('flows the tracePolicy and a failed state into the finalizer ctx', async () => {
    const ctx = await runTest('checkout fails', {
      passed: false,
      error: new Error('x')
    })
    // Both halves of "retain-on-failure is no longer a no-op for WDIO":
    // the policy reached the finalizer, and the failing state is on the entry
    // its retention evaluator reads.
    expect(ctx.policy).toBe('retain-on-failure')
    expect(
      ctx.testMetadata.get(deterministicUid(file, 'checkout fails'))?.state
    ).toBe('failed')
  })

  it('flags attemptInfoAvailable so retry-aware policies use per-test attempt', async () => {
    const ctx = (await runTest('trace opts', { passed: true })) as {
      attemptInfoAvailable?: boolean
    }
    expect(ctx.attemptInfoAvailable).toBe(true)
  })

  it('uses the tracker attempt even when WDIO reports retries.attempts:0', async () => {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure-and-retries'
    })
    await service.before({} as never, [], mockBrowser)
    const title = 'flaky login'
    // Two starts before a single end simulate a same-process (Mocha) retry.
    // WDIO's mocha framework reports retries.attempts:0 even on the retry, so
    // the runner field must NOT clobber the tracker's real count of 1.
    const wdioResult = { passed: true, retries: { attempts: 0 } }
    service.beforeTest({ file, fullTitle: title })
    service.beforeTest({ file, fullTitle: title })
    await service.afterTest({ file, fullTitle: title }, {}, wdioResult)
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      testMetadata: Map<string, { attempt?: number }>
    }
    expect(ctx.testMetadata.get(deterministicUid(file, title))?.attempt).toBe(1)
  })

  it('keeps the metadata attempt on the attempt the manifest records, even when the runner reports more', async () => {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure-and-retries'
    })
    await service.before({} as never, [], mockBrowser)
    const title = 'checkout retries'
    const wdioResult = { passed: true, retries: { attempts: 3 } }
    service.beforeTest({ file, fullTitle: title })
    await service.afterTest({ file, fullTitle: title }, {}, wdioResult)
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      testMetadata: Map<string, { attempt?: number }>
      outcomes: { attemptsFor(uid: string): Array<{ attempt: number }> }
    }
    const uid = deterministicUid(file, title)
    expect(ctx.testMetadata.get(uid)?.attempt).toBe(0)
    expect(ctx.outcomes.attemptsFor(uid).map((r) => r.attempt)).toEqual([0])
  })

  it('numbers a specFileRetries rerun worker from the attempt its runner reports', async () => {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure'
    })
    const config = { reporters: [] as unknown[] }
    service.beforeSession(config as never, { browserName: 'chrome' } as never)
    const DevToolsReporter = config.reporters[0] as new (options: {
      logFile: string
    }) => TestReporter
    new DevToolsReporter({ logFile: '/tmp/rerun.log' }).onRunnerStart({
      specFileAttempt: 1
    } as RunnerStats)
    await service.before({} as never, [], mockBrowser)
    const title = 'rerun worker'
    service.beforeTest({ file, fullTitle: title })
    await service.afterTest({ file, fullTitle: title }, {}, { passed: true })
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      testMetadata: Map<string, { attempt?: number }>
      outcomes: {
        attemptsFor(uid: string): Array<{ attempt: number; final?: boolean }>
      }
    }
    const uid = deterministicUid(file, title)
    expect(ctx.testMetadata.get(uid)?.attempt).toBe(1)
    expect(ctx.outcomes.attemptsFor(uid).map((r) => r.attempt)).toEqual([1])
  })

  it('takes a Cucumber scenario duration from its own start and end', async () => {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure'
    })
    await service.before({} as never, [], mockBrowser)
    const uri = '/proj/features/cart.feature'
    service.beforeScenario({ pickle: { uri, name: 'timed scenario' } })
    await service.afterScenario(
      { pickle: { uri, name: 'timed scenario' } },
      { passed: true, duration: 0.975347 }
    )
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      testMetadata: TestMetadataMap
    }
    const entry = ctx.testMetadata.get(deterministicUid(uri, 'timed scenario'))
    expect(entry?.durationMs).toBe(
      (entry?.endTime ?? NaN) - (entry?.startTime ?? NaN)
    )
  })

  it('ends a test before the service waits for its own command hooks', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const settle = vi
      .spyOn(HooksInFlight.prototype, 'settled')
      .mockImplementation(async () => {
        vi.setSystemTime(13_000)
        return true
      })
    try {
      const service = new DevToolsHookService({
        mode: 'trace',
        tracePolicy: 'retain-on-failure'
      })
      await service.before({} as never, [], mockBrowser)
      const uri = '/proj/features/cart.feature'
      const file = '/proj/specs/cart.spec.ts'
      vi.setSystemTime(1_000)
      service.beforeScenario({ pickle: { uri, name: 'settling scenario' } })
      service.beforeTest({ file, title: 'settling test' } as never)
      vi.setSystemTime(3_000)
      await service.afterScenario(
        { pickle: { uri, name: 'settling scenario' } },
        { passed: true }
      )
      vi.setSystemTime(3_000)
      await service.afterTest({ file, title: 'settling test' }, undefined, {
        passed: true,
        duration: 2_000
      })
      await service.after()
      const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
        testMetadata: TestMetadataMap
      }
      const scenario = ctx.testMetadata.get(
        deterministicUid(uri, 'settling scenario')
      )
      const test = ctx.testMetadata.get(deterministicUid(file, 'settling test'))
      expect(scenario).toMatchObject({ endTime: 3_000, durationMs: 2_000 })
      expect(test?.endTime).toBe(3_000)
    } finally {
      settle.mockRestore()
      vi.useRealTimers()
    }
  })

  it('ends an attempt before the service waits for its command hooks', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const settle = vi
      .spyOn(HooksInFlight.prototype, 'settled')
      .mockImplementation(async () => {
        vi.setSystemTime(13_000)
        return true
      })
    try {
      const service = new DevToolsHookService({
        mode: 'trace',
        tracePolicy: 'retain-on-failure'
      })
      await service.before({} as never, [], mockBrowser)
      const title = 'settling attempt'
      vi.setSystemTime(1_000)
      service.beforeTest({ file, fullTitle: title })
      vi.setSystemTime(3_000)
      await service.afterTest({ file, fullTitle: title }, {}, { passed: true })
      await service.after()
      const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
        outcomes: { attemptsFor(uid: string): Array<{ endTime?: number }> }
      }
      expect(
        ctx.outcomes.attemptsFor(deterministicUid(file, title))
      ).toMatchObject([{ endTime: 3_000 }])
    } finally {
      settle.mockRestore()
      vi.useRealTimers()
    }
  })

  it('leaves no failure message on a failed scenario that reported no error', async () => {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure'
    })
    await service.before({} as never, [], mockBrowser)
    const uri = '/proj/features/cart.feature'
    service.beforeScenario({ pickle: { uri, name: 'pending scenario' } })
    await service.afterScenario(
      { pickle: { uri, name: 'pending scenario' } },
      { passed: false }
    )
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      testMetadata: TestMetadataMap
    }
    const entry = ctx.testMetadata.get(
      deterministicUid(uri, 'pending scenario')
    )
    expect(entry?.state).toBe('failed')
    expect(entry?.error).toBeUndefined()
  })

  async function stampedError(error: string): Promise<string | undefined> {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure'
    })
    await service.before({} as never, [], mockBrowser)
    const file = '/proj/specs/stack.spec.ts'
    service.beforeTest({ file, title: 'fails' } as never)
    await service.afterTest({ file, title: 'fails' }, undefined, {
      passed: false,
      error
    })
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      testMetadata: TestMetadataMap
    }
    return ctx.testMetadata.get(deterministicUid(file, 'fails'))?.error
  }

  it('leaves no failure message when the error is only stack lines', async () => {
    expect(
      await stampedError('    at foo (a.js:1:2)\n    at bar (b.js:3:4)')
    ).toBeUndefined()
  })

  it('cuts at a stack whose first frame has no file location', async () => {
    expect(
      await stampedError(
        'Error: x\n    at new Promise (<anonymous>)\n    at foo (a.js:1:2)'
      )
    ).toBe('Error: x')
  })

  it('cuts a stack that ends in a newline or holds a blank line', async () => {
    expect(
      await stampedError(
        'Error: x\n    at foo (a.js:1:2)\n\n    at bar (b.js:3:4)\n'
      )
    ).toBe('Error: x')
  })

  it('keeps an "at" message line that a blank line separates from the stack', async () => {
    expect(
      await stampedError('Expected:\n  at least 2\n\n  at foo (a.js:1:2)')
    ).toBe('Expected:\n  at least 2\n')
  })

  it('cuts an unlocated frame above a blank line when its run holds a located frame', async () => {
    expect(
      await stampedError(
        'Error: x\n  at a (x.js:1:2)\n  at native\n\n  at b (y.js:3:4)'
      )
    ).toBe('Error: x')
  })

  // A scan that revisits the blanks above each blank takes ~3 s here; one pass takes a few ms.
  it(
    'cuts a stack padded with many blank lines',
    { timeout: 1000 },
    async () => {
      const blanks = '\n'.repeat(20_000)
      expect(
        await stampedError(
          `Error: x\n  at a (x.js:1:2)${blanks}  at b (y.js:3:4)${blanks}`
        )
      ).toBe('Error: x')
    }
  )

  it('keeps a located-looking "at" line in the middle of the message', async () => {
    expect(
      await stampedError(
        'Expected:\n  at index 5:10\nReceived: 1\n    at foo (a.js:1:2)'
      )
    ).toBe('Expected:\n  at index 5:10\nReceived: 1')
  })

  it('keeps a trailing "at" line when no located frame follows', async () => {
    expect(await stampedError('Expected:\n  at least 2')).toBe(
      'Expected:\n  at least 2'
    )
  })

  it('keeps a message line that starts with "at" but is not a stack frame', async () => {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure'
    })
    await service.before({} as never, [], mockBrowser)
    const file = '/proj/specs/cart.spec.ts'
    service.beforeTest({ file, title: 'counts items' } as never)
    await service.afterTest({ file, title: 'counts items' }, undefined, {
      passed: false,
      error:
        'Expected:\n  at least 2\nReceived: 1\n    at async Context.<anonymous> (cart.spec.ts:4:9)'
    })
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      testMetadata: TestMetadataMap
    }
    expect(
      ctx.testMetadata.get(deterministicUid(file, 'counts items'))?.error
    ).toBe('Expected:\n  at least 2\nReceived: 1')
  })

  it("keeps a Cucumber failure's message and drops its stack trace", async () => {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure'
    })
    await service.before({} as never, [], mockBrowser)
    const uri = '/proj/features/cart.feature'
    service.beforeScenario({ pickle: { uri, name: 'failing scenario' } })
    await service.afterScenario(
      { pickle: { uri, name: 'failing scenario' } },
      {
        passed: false,
        error:
          'AssertionError: expected 2\n+ actual 1\n    at World.<anonymous> (steps.ts:4:9)\n    at run (cucumber.js:1:1)\nCaused by: Error: inner\n    at x (y.ts:1:1)'
      }
    )
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      testMetadata: TestMetadataMap
    }
    const entry = ctx.testMetadata.get(
      deterministicUid(uri, 'failing scenario')
    )
    expect(entry?.error).toBe('AssertionError: expected 2\n+ actual 1')
  })

  it("records the reporter's test:retry on the retried test, not the current one", async () => {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure'
    })
    const config = { reporters: [] as unknown[] }
    service.beforeSession(config as never, { browserName: 'chrome' } as never)
    const Reporter = config.reporters.at(-1) as new (options: object) => {
      onTestRetry(stats: unknown): void
    }
    const reporter = new Reporter({ logFile: '/tmp/test.log' })
    await service.before({} as never, [], mockBrowser)
    // Two same-titled tests in different suites interleave; `b` is current when `a` retries.
    service.beforeTest({ file, fullTitle: 'a logs in' })
    service.beforeTest({ file, fullTitle: 'b logs in' })
    // An outcome hook that reads the attempt as passed isolates the retry signal.
    await service.afterTest(
      { file, fullTitle: 'a logs in' },
      {},
      { passed: true }
    )
    reporter.onTestRetry({
      uid: 'stable-x',
      title: 'logs in',
      fullTitle: 'a.logs in',
      parent: 'a',
      file
    })
    await service.afterTest(
      { file, fullTitle: 'b logs in' },
      {},
      { passed: true }
    )
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      outcomes: { forTest(uid: string): unknown[] }
    }
    const uidA = deterministicUid(file, 'a logs in')
    const uidB = deterministicUid(file, 'b logs in')
    expect(ctx.outcomes.forTest(uidA)).toEqual([
      { uid: uidA, attempt: 0, state: 'failed' }
    ])
    expect(ctx.outcomes.forTest(uidB)).toEqual([
      { uid: uidB, attempt: 0, state: 'passed' }
    ])
  })

  it('stamps a Cucumber scenario state in afterScenario', async () => {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure'
    })
    await service.before({} as never, [], mockBrowser)
    const uri = '/proj/features/cart.feature'
    service.beforeScenario({ pickle: { uri, name: 'add to cart' } })
    await service.afterScenario(
      { pickle: { uri, name: 'add to cart' } },
      { passed: false }
    )
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      testMetadata: Map<string, { state?: string }>
    }
    expect(
      ctx.testMetadata.get(deterministicUid(uri, 'add to cart'))?.state
    ).toBe('failed')
  })

  it('records start, end, framework duration and the failure message', async () => {
    const before = Date.now()
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure'
    })
    await service.before({} as never, [], mockBrowser)
    service.beforeTest({ file, fullTitle: 'timed fails' })
    await service.afterTest(
      { file, fullTitle: 'timed fails' },
      {},
      { passed: false, error: new Error('boom'), duration: 42 }
    )
    await service.after()
    const after = Date.now()
    const entry = finalizedEntry('timed fails')
    expect(entry?.durationMs).toBe(42)
    expect(entry?.error).toBe('boom')
    expect(entry?.startTime).toBeGreaterThanOrEqual(before)
    expect(entry?.endTime).toBeLessThanOrEqual(after)
    expect(entry?.startTime).toBeLessThanOrEqual(entry?.endTime ?? NaN)
  })

  it('clears the failed attempt error when a retry passes', async () => {
    const service = new DevToolsHookService({
      mode: 'trace',
      tracePolicy: 'retain-on-failure'
    })
    await service.before({} as never, [], mockBrowser)
    service.beforeTest({ file, fullTitle: 'flaky' })
    await service.afterTest(
      { file, fullTitle: 'flaky' },
      {},
      { passed: false, error: new Error('first try') }
    )
    service.beforeTest({ file, fullTitle: 'flaky' })
    await service.afterTest(
      { file, fullTitle: 'flaky' },
      {},
      { passed: true, duration: 7 }
    )
    await service.after()
    const entry = finalizedEntry('flaky')
    expect(entry?.state).toBe('passed')
    expect(entry?.error).toBeUndefined()
    expect(entry?.durationMs).toBe(7)
  })

  function finalizedEntry(title: string): TestMetadataEntry | undefined {
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      testMetadata: TestMetadataMap
    }
    return ctx.testMetadata.get(deterministicUid(file, title))
  }
})

/**
 * Session metadata resolves on the driver, so it lands after `before()` has
 * returned. A spec that fails immediately therefore finalized while the read
 * was still in flight, and the zip got the exporter's fallback viewport and no
 * device — the values #345 exists to carry. Finalize has to wait for it.
 */
describe('session metadata vs. an immediately finalizing spec', () => {
  const mockBrowser = (
    resolveWindowSize: () => Promise<{ width: number; height: number }>
  ) =>
    ({
      sessionId: 'sess-race',
      isMobile: true,
      isAndroid: true,
      execute: vi.fn().mockResolvedValue(undefined),
      getWindowSize: vi.fn(resolveWindowSize),
      takeScreenshot: vi.fn().mockResolvedValue('shot'),
      getWindowRect: vi.fn().mockResolvedValue({
        width: 1,
        height: 1,
        offsetLeft: 0,
        offsetTop: 0
      }),
      on: vi.fn(),
      emit: vi.fn(),
      addCommand: vi.fn(),
      options: { rootDir: '/proj' },
      capabilities: {
        platformName: 'android',
        deviceName: '28111FDH200CUX',
        udid: '28111FDH200CUX',
        deviceModel: 'Pixel 7',
        platformVersion: '14'
      }
    }) as never

  beforeEach(() => {
    vi.clearAllMocks()
    finalizeTraceExport.mockResolvedValue([])
  })

  it('hands the in-flight read to finalize as pending work', async () => {
    let release: (size: { width: number; height: number }) => void = () => {}
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before(
      {} as never,
      [],
      mockBrowser(
        () =>
          new Promise<{ width: number; height: number }>((resolve) => {
            release = resolve
          })
      )
    )

    // Finalize while the driver has not answered yet — the race the review
    // found. The promise must reach core, which settles it under its own cap.
    // `metadataCapture` rather than the generic pending list: this read belongs
    // to no slice, so core awaits it for EVERY trace it writes — a per-test
    // slice flushed before it lands would carry the fallback viewport, and an
    // artifact already written cannot be corrected.
    await service.after()
    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      metadataCapture?: Promise<unknown>
    }
    expect(ctx.metadataCapture).toBeDefined()

    release({ width: 1080, height: 2219 })
    await ctx.metadataCapture
    // And once it lands it is STORED, not merely published: the zip reads this.
    expect(mockSessionCapturerInstance.mergeMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        viewport: expect.objectContaining({ width: 1080, height: 2219 }),
        device: { platform: 'android', name: 'Pixel 7', version: '14' }
      })
    )
  })

  it('never rejects, so an unhandled rejection cannot outrun finalize', async () => {
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before(
      {} as never,
      [],
      mockBrowser(() => Promise.reject(new Error('no such session')))
    )
    await service.after()

    const ctx = finalizeTraceExport.mock.calls.at(-1)?.[0] as {
      metadataCapture?: Promise<unknown>
    }
    await expect(ctx.metadataCapture).resolves.toBeUndefined()
    // The viewport is dropped; everything else the session knew survives.
    expect(mockSessionCapturerInstance.mergeMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        device: { platform: 'android', name: 'Pixel 7', version: '14' }
      })
    )
  })
})
