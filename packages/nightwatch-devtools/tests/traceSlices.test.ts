import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, it, expect, vi } from 'vitest'
import { buildSpecCapturer } from '@wdio/devtools-core'
import { shouldRetainTrace, TestAttemptTracker } from '@wdio/devtools-core'
import type { SpecRange, TraceArtifact } from '@wdio/devtools-core'
import * as cuc from '../src/cucumber-lifecycle.js'
import {
  recordTestSliceBoundary,
  recordSpecSliceBoundary,
  flushTestSlice,
  type TestSliceCtx
} from '../src/trace-slices.js'
import { PLUGIN_GLOBAL_KEY } from '../src/plugin-global-key.js'
import type { SessionCapturer } from '../src/session.js'
import type { TraceGranularity } from '../src/types.js'

function makeCtx(traceMode: boolean, granularity: TraceGranularity) {
  const capturer = {
    commandsLog: [],
    consoleLogs: [],
    networkRequests: [],
    mutations: [],
    traceLogs: [],
    actionSnapshots: []
  } as unknown as SessionCapturer
  const artifacts: TraceArtifact[] = []
  const flushTraceRange = vi.fn(
    async (range: SpecRange): Promise<TraceArtifact> => {
      const artifact: TraceArtifact = {
        kind: 'trace',
        path: `/out/${range.key}.zip`,
        scope: range.testUid ? 'test' : 'spec',
        key: range.key,
        testUids: range.testUid ? [range.testUid] : [],
        retained: true
      }
      artifacts.push(artifact)
      return artifact
    }
  )
  const ctx: TestSliceCtx = {
    sessionCapturer: capturer,
    traceMode,
    traceGranularity: granularity,
    specRanges: [],
    flushedSpecs: new Set<string>(),
    flushTraceRange
  }
  return { ctx, artifacts, flushTraceRange }
}

describe('test granularity — recordTestSliceBoundary', () => {
  it('records a per-test slice keyed on the test uid', () => {
    const { ctx } = makeCtx(true, 'test')
    recordTestSliceBoundary(ctx, '/login.spec.js', 'uid-1')
    expect(ctx.specRanges).toHaveLength(1)
    expect(ctx.specRanges[0]).toMatchObject({
      key: 'uid-1',
      testUid: 'uid-1',
      specFile: '/login.spec.js'
    })
  })

  it('keys a retry of the same test as a distinct slice', () => {
    const { ctx } = makeCtx(true, 'test')
    recordTestSliceBoundary(ctx, '/a.spec.js', 'uid-1')
    recordTestSliceBoundary(ctx, '/a.spec.js', 'uid-1') // retry
    recordTestSliceBoundary(ctx, '/a.spec.js', 'uid-2') // sibling test
    expect(ctx.specRanges.map((r) => r.key)).toEqual([
      'uid-1',
      'uid-1-retry1',
      'uid-2'
    ])
    // Every slice stays a test slice (base uid preserved for metadata filter).
    expect(ctx.specRanges.map((r) => r.testUid)).toEqual([
      'uid-1',
      'uid-1',
      'uid-2'
    ])
  })
})

describe('test granularity — flushTestSlice', () => {
  it('emits one artifact per test slice, flushing the current test at its end', () => {
    const { ctx, artifacts, flushTraceRange } = makeCtx(true, 'test')
    recordTestSliceBoundary(ctx, '/a.spec.js', 'uid-1')
    flushTestSlice(ctx)
    recordTestSliceBoundary(ctx, '/a.spec.js', 'uid-2')
    flushTestSlice(ctx)

    expect(flushTraceRange).toHaveBeenCalledTimes(2)
    expect(artifacts.map((a) => a.key)).toEqual(['uid-1', 'uid-2'])
    expect(artifacts.every((a) => a.scope === 'test')).toBe(true)
  })

  it('flushes each attempt separately so retries become distinct artifacts', () => {
    const { ctx, artifacts } = makeCtx(true, 'test')
    recordTestSliceBoundary(ctx, '/a.spec.js', 'uid-1')
    flushTestSlice(ctx) // attempt 0 flushed before the retry can overwrite it
    recordTestSliceBoundary(ctx, '/a.spec.js', 'uid-1')
    flushTestSlice(ctx) // attempt 1

    expect(artifacts.map((a) => a.key)).toEqual(['uid-1', 'uid-1-retry1'])
  })

  it('does nothing when there is no recorded slice', () => {
    const { ctx, flushTraceRange } = makeCtx(true, 'test')
    flushTestSlice(ctx)
    expect(flushTraceRange).not.toHaveBeenCalled()
  })

  it('captures before finalize and quit under Cucumber LIFO After', async () => {
    const tracker = new TestAttemptTracker()
    const base = makeCtx(true, 'test').ctx
    const step = { state: 'running', end: null }
    const scen = { uid: 's1', state: 'running', tests: [step] }
    let cur: unknown = scen
    tracker.recordStart('s1', 'a.feature')

    const log: string[] = []
    const noop = () => {}
    const cap = async () => void log.push('cap')
    const sc = base.sessionCapturer as unknown as Record<string, unknown>
    sc.snapshotCaptures = []
    sc.captureTraceAtTestEnd = sc.captureFinalFrame = cap
    const stub = new Proxy(noop, { get: () => noop })
    const fields: Record<string, unknown> = {
      ...base,
      flushTraceRange: (r: SpecRange) => {
        const outcomes = tracker.forTest(r.testUid!, 0)
        const opt = { outcomes, attemptInfoAvailable: true }
        const d = shouldRetainTrace('retain-on-failure', opt)
        log.push(`flush:${scen.state}:${step.state}:${d.retain}:${!d.failOpen}`)
      },
      getCurrentScenarioSuite: () => cur,
      setCurrentScenarioSuite: (s: unknown) => (cur = s),
      recordOutcome: tracker.recordOutcome.bind(tracker),
      emitTestArtifacts: (id: string, f: boolean) =>
        void log.push(`art:${id}:${f}:${tracker.forTest(id, 0)[0]?.state}`)
    }
    const get = (t: typeof fields, k: string) => (k in t ? t[k] : stub)
    const p = new Proxy(fields, { get })
    const ctx = p as unknown as cuc.CucumberLifecycleCtx
    recordTestSliceBoundary(ctx, 'a.feature', 's1')

    type Hook = (this: unknown, arg: unknown) => Promise<void>
    const hooks: Hook[] = [async () => void log.push('quit')]
    const url = new URL('../src/helpers/cucumberHooks.cts', import.meta.url)
    const js = ts.transpileModule(readFileSync(url, 'utf8'), {}).outputText
    const After = (...a: unknown[]) => hooks.push(a.at(-1) as Hook)
    const api = { Before: noop, BeforeStep: noop, AfterStep: noop, After }
    const before = cuc.captureCucumberScenarioBeforeQuit.bind(null, ctx)
    const after = cuc.finalizeCucumberScenario.bind(null, ctx)
    const plugin = { cucumberBeforeQuit: before, cucumberAfter: after }
    const globalThis = { [PLUGIN_GLOBAL_KEY]: plugin }
    const require = (s: string) => (s[0] === '@' ? api : { PLUGIN_GLOBAL_KEY })
    runInNewContext(js, { require, globalThis })
    const arg = { result: { status: 'FAILED' }, pickle: { uri: 'a.feature' } }
    for (const h of hooks.reverse()) {
      await h.call({ browser: {} }, arg)
    }
    const want = 'cap|cap|flush:failed:failed:true:true|art:s1:true:failed|quit'
    expect([cur, log.join('|')]).toEqual([null, want])
  })
})

describe('test slices over a capturer that survives its session', () => {
  /** Append a scenario's worth of rows to the shared accumulators. */
  const runScenario = (ctx: TestSliceCtx, rows: string[]) => {
    const capturer = ctx.sessionCapturer as unknown as {
      commandsLog: string[]
      mutations: string[]
    }
    capturer.commandsLog.push(...rows)
    capturer.mutations.push(`${rows[0]}-dom`)
  }

  it('starts each scenario slice where the previous one left off', () => {
    // One capturer outlives every session, so a boundary's start indices are
    // real offsets into the run's arrays.
    const { ctx } = makeCtx(true, 'test')

    recordTestSliceBoundary(ctx, '/login.feature', 'scenario-1')
    runScenario(ctx, ['nav', 'wait', 'fill'])
    flushTestSlice(ctx)
    recordTestSliceBoundary(ctx, '/login.feature', 'scenario-2')
    runScenario(ctx, ['nav-2', 'click-2'])
    flushTestSlice(ctx)

    expect(ctx.specRanges.map((r) => r.commandStartIdx)).toEqual([0, 3])
    expect(ctx.specRanges.map((r) => r.mutationStartIdx)).toEqual([0, 1])
  })

  it('slices the second scenario down to its own rows', () => {
    // The eager flush is open-ended (no nextRange), which is only correct
    // because it runs before the next scenario's boundary — this is the guard.
    const { ctx } = makeCtx(true, 'test')

    recordTestSliceBoundary(ctx, '/login.feature', 'scenario-1')
    runScenario(ctx, ['nav', 'wait', 'fill'])
    flushTestSlice(ctx)
    recordTestSliceBoundary(ctx, '/login.feature', 'scenario-2')
    runScenario(ctx, ['nav-2', 'click-2'])
    flushTestSlice(ctx)

    const slice = buildSpecCapturer(
      ctx.sessionCapturer as unknown as Parameters<typeof buildSpecCapturer>[0],
      ctx.specRanges[1]
    )
    expect(slice.commandsLog).toEqual(['nav-2', 'click-2'])
    expect(slice.mutations).toEqual(['nav-2-dom'])
  })
})

describe('test-slice helpers are inert outside trace + test granularity', () => {
  it('no-ops for spec and session granularity', () => {
    for (const granularity of ['spec', 'session'] as TraceGranularity[]) {
      const { ctx, flushTraceRange } = makeCtx(true, granularity)
      recordTestSliceBoundary(ctx, '/a.spec.js', 'uid-1')
      flushTestSlice(ctx)
      expect(ctx.specRanges).toHaveLength(0)
      expect(flushTraceRange).not.toHaveBeenCalled()
    }
  })

  it('no-ops in live mode even at test granularity', () => {
    const { ctx, flushTraceRange } = makeCtx(false, 'test')
    recordTestSliceBoundary(ctx, '/a.spec.js', 'uid-1')
    flushTestSlice(ctx)
    expect(ctx.specRanges).toHaveLength(0)
    expect(flushTraceRange).not.toHaveBeenCalled()
  })
})

describe('spec granularity is unchanged by the test-slice work', () => {
  it('records one slice per spec file and flushes the previous on transition', () => {
    const { ctx, artifacts, flushTraceRange } = makeCtx(true, 'spec')
    recordSpecSliceBoundary(ctx, '/a.spec.js')
    expect(ctx.specRanges.map((r) => r.key)).toEqual(['/a.spec.js'])
    expect(flushTraceRange).not.toHaveBeenCalled() // no previous spec yet

    recordSpecSliceBoundary(ctx, '/a.spec.js') // same spec → shared slice
    expect(ctx.specRanges).toHaveLength(1)

    recordSpecSliceBoundary(ctx, '/b.spec.js') // new spec → flush previous
    expect(ctx.specRanges.map((r) => r.key)).toEqual([
      '/a.spec.js',
      '/b.spec.js'
    ])
    expect(artifacts.map((a) => a.key)).toEqual(['/a.spec.js'])
    expect(artifacts[0].scope).toBe('spec')
  })

  it('records nothing for session or test granularity', () => {
    for (const granularity of ['session', 'test'] as TraceGranularity[]) {
      const { ctx, flushTraceRange } = makeCtx(true, granularity)
      recordSpecSliceBoundary(ctx, '/a.spec.js')
      expect(ctx.specRanges).toHaveLength(0)
      expect(flushTraceRange).not.toHaveBeenCalled()
    }
  })
})
