import { describe, it, expect, vi } from 'vitest'
import { RetryTracker } from '@wdio/devtools-core'

import { resetSignatureCounters } from '../src/helpers/utils.js'
import { SuiteManager } from '../src/helpers/suiteManager.js'
import { TestReporter } from '../src/reporter.js'
import {
  endScenario,
  endTest,
  ensureRunnerlessTracking,
  flushPendingTestActions,
  startScenario,
  startTest,
  type TestManagementCtx
} from '../src/test-management.js'
import { SessionCapturer } from '../src/session.js'
import {
  buildTraceExportContext,
  type SessionLifecycleCtx
} from '../src/session-lifecycle.js'
import type { SuiteStats } from '../src/types.js'

function makeCtx(upstream = vi.fn()): TestManagementCtx {
  resetSignatureCounters()
  const testReporter = new TestReporter(upstream)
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

const roots = (ctx: TestManagementCtx): SuiteStats[] =>
  ctx.suiteManager!.getRootSuites()

const testTitles = (suite: SuiteStats) =>
  suite.tests.map((t) => (typeof t === 'string' ? t : t.title))

function runTest(
  ctx: TestManagementCtx,
  name: string,
  file: string,
  suiteName: string
) {
  startTest(ctx, name, { file, suiteName })
  endTest(ctx, 'passed')
}

describe('root suites', () => {
  it('reports each top-level suite of a file as a root of its own, holding its own tests', () => {
    const ctx = makeCtx()
    runTest(ctx, 'ticks a box', '/repo/specs/forms.spec.js', 'Checkboxes')
    runTest(ctx, 'picks option 2', '/repo/specs/forms.spec.js', 'Dropdown')

    expect(roots(ctx).map((s) => s.title)).toEqual(['Checkboxes', 'Dropdown'])
    expect(roots(ctx).map(testTitles)).toEqual([
      ['ticks a box'],
      ['picks option 2']
    ])
  })

  it("keeps a test's title with those of the suites around it, which a rerun filters by", () => {
    const ctx = makeCtx()
    const fullTitle = 'Checkboxes when empty ticks a box'
    startTest(ctx, 'ticks a box', { suiteName: 'Checkboxes', fullTitle })
    expect(roots(ctx)[0].tests[0]).toMatchObject({
      title: 'ticks a box',
      fullTitle
    })
  })

  it("names the spec file as each root's file, not the working folder", () => {
    const ctx = makeCtx()
    runTest(ctx, 'ticks a box', '/repo/specs/forms.spec.js', 'Checkboxes')
    runTest(ctx, 'logs in', '/repo/specs/login.spec.js', 'Login')

    expect(roots(ctx).map((s) => s.file)).toEqual([
      '/repo/specs/forms.spec.js',
      '/repo/specs/login.spec.js'
    ])
  })

  it('keeps one root, under one uid, for every test of the same suite', () => {
    const ctx = makeCtx()
    runTest(ctx, 'ticks a box', '/repo/specs/forms.spec.js', 'Checkboxes')
    runTest(ctx, 'unticks a box', '/repo/specs/forms.spec.js', 'Checkboxes')

    expect(roots(ctx)).toHaveLength(1)
    expect(testTitles(roots(ctx)[0])).toEqual(['ticks a box', 'unticks a box'])
  })

  it('gives the same suite the same uid in a rerun process, so the dashboard merges it', () => {
    const first = makeCtx()
    runTest(first, 'a', '/repo/specs/forms.spec.js', 'Checkboxes')
    runTest(first, 'b', '/repo/specs/forms.spec.js', 'Dropdown')
    const rerun = makeCtx()
    runTest(rerun, 'b', '/repo/specs/forms.spec.js', 'Dropdown')

    expect(roots(rerun)[0].uid).toBe(roots(first)[1].uid)
  })

  it('ends every root when the run finalizes', () => {
    const ctx = makeCtx()
    runTest(ctx, 'ticks a box', '/repo/specs/forms.spec.js', 'Checkboxes')
    runTest(ctx, 'picks option 2', '/repo/specs/forms.spec.js', 'Dropdown')
    ctx.suiteManager!.finalize()

    expect(roots(ctx).map((s) => s.end instanceof Date)).toEqual([true, true])
    expect(roots(ctx).map((s) => s.state)).toEqual(['passed', 'passed'])
  })

  it('reopens a suite the run comes back to, so its later tests count toward its end', () => {
    const ctx = makeCtx()
    runTest(ctx, 'first', '/repo/specs/forms.spec.js', 'Checkboxes')
    runTest(ctx, 'between', '/repo/specs/forms.spec.js', 'Dropdown')
    startTest(ctx, 'last', {
      file: '/repo/specs/forms.spec.js',
      suiteName: 'Checkboxes'
    })
    endTest(ctx, 'failed', 'boom')
    ctx.suiteManager!.finalize()

    expect(roots(ctx).map((s) => s.title)).toEqual(['Checkboxes', 'Dropdown'])
    expect(roots(ctx).map((s) => s.state)).toEqual(['failed', 'passed'])
  })

  it('builds the same roots from test starts buffered before the session existed', () => {
    const ctx = makeCtx()
    const suiteManager = ctx.suiteManager
    ctx.suiteManager = undefined
    runTest(ctx, 'ticks a box', '/repo/specs/forms.spec.js', 'Checkboxes')
    runTest(ctx, 'picks option 2', '/repo/specs/forms.spec.js', 'Dropdown')
    ctx.suiteManager = suiteManager
    flushPendingTestActions(ctx)

    expect(roots(ctx).map((s) => s.title)).toEqual(['Checkboxes', 'Dropdown'])
    expect(roots(ctx).map(testTitles)).toEqual([
      ['ticks a box'],
      ['picks option 2']
    ])
  })

  it('keeps the session test a command made before the first named suite, finished, in a suite of its own', () => {
    const ctx = makeCtx()
    ensureRunnerlessTracking(ctx, 'node')
    ctx.testManager!.getOrEnsureTest()
    runTest(ctx, 'logs in', '/repo/specs/login.spec.js', 'Login')
    ctx.suiteManager!.finalize()

    expect(roots(ctx).map((s) => s.title)).toEqual([
      'Selenium Session',
      'Login'
    ])
    expect(roots(ctx).map(testTitles)).toEqual([
      ['Selenium Session'],
      ['logs in']
    ])
    expect(
      roots(ctx).flatMap((s) =>
        s.tests.map((t) => (typeof t === 'string' ? t : t.state))
      )
    ).toEqual(['passed', 'passed'])
  })

  it('publishes no root before it holds a test, so a placeholder the first suite adopts never reaches the dashboard', () => {
    const upstream = vi.fn()
    const ctx = makeCtx(upstream)
    ensureRunnerlessTracking(ctx, 'node')
    runTest(ctx, 'logs in', '/repo/specs/login.spec.js', 'Login')

    const published = new Set(
      upstream.mock.calls.flatMap(([payload]) =>
        (payload as Record<string, unknown>[]).flatMap(Object.keys)
      )
    )
    expect([...published]).toEqual([roots(ctx)[0].uid])
  })

  it("gives a suite that adopts the session's placeholder root the uid its file and title give it", () => {
    const full = makeCtx()
    ensureRunnerlessTracking(full, 'node')
    runTest(full, 'a', '/repo/specs/forms.spec.js', 'Checkboxes')
    runTest(full, 'b', '/repo/specs/forms.spec.js', 'Dropdown')
    const rerun = makeCtx()
    ensureRunnerlessTracking(rerun, 'node')
    runTest(rerun, 'b', '/repo/specs/forms.spec.js', 'Dropdown')

    expect(roots(rerun)[0].uid).toBe(roots(full)[1].uid)
    expect(roots(rerun)[0].uid).not.toBe(roots(full)[0].uid)
  })

  it("hands the trace every root's tests, not only the last suite's", () => {
    const ctx = makeCtx()
    runTest(ctx, 'ticks a box', '/repo/specs/forms.spec.js', 'Checkboxes')
    runTest(ctx, 'picks option 2', '/repo/specs/forms.spec.js', 'Dropdown')
    const capturer = new SessionCapturer()
    try {
      // Cast: buildTraceExportContext reads only these fields of the lifecycle ctx.
      const lifecycle = {
        options: { mode: 'trace' },
        suiteManager: ctx.suiteManager,
        actionSnapshots: [],
        specRanges: [],
        flushedSpecs: new Set<string>(),
        traceFlushes: [],
        snapshotCaptures: []
      } as unknown as SessionLifecycleCtx
      const traceCtx = buildTraceExportContext(
        lifecycle,
        capturer,
        'sess-1',
        '/repo/specs/forms.spec.js'
      )
      const uids = roots(ctx).flatMap((s) =>
        s.tests.map((t) => (typeof t === 'string' ? t : t.uid))
      )
      expect(uids.every((uid) => traceCtx.testMetadata.has(uid))).toBe(true)
    } finally {
      capturer.cleanup()
    }
  })

  it('publishes a feature and its scenario when the scenario starts, before any step', () => {
    const upstream = vi.fn()
    const ctx = makeCtx(upstream)
    startScenario(ctx, 'adds an item', {
      file: '/repo/features/cart.feature',
      featureName: 'Cart'
    })

    const published = new Set(
      upstream.mock.calls.flatMap(([payload]) =>
        (payload as Record<string, unknown>[]).flatMap(Object.keys)
      )
    )
    const feature = roots(ctx)[0]
    expect([...published].sort()).toEqual(
      [feature.uid, feature.suites[0].uid].sort()
    )
  })

  it("keeps a test for the first scenario's Before-hook commands until its first step starts", () => {
    const ctx = makeCtx()
    startScenario(ctx, 'adds an item', {
      file: '/repo/features/cart.feature',
      featureName: 'Cart'
    })
    const hookTest = ctx.testManager!.getOrEnsureTest()
    startTest(ctx, 'Given a cart', { file: '/repo/features/steps.js' })

    expect(hookTest).not.toBeNull()
    expect(roots(ctx)[0].suites[0].tests).toContain(hookTest)
    expect(hookTest!.state).toBe('passed')
  })

  it('ends the session test when the first Cucumber scenario starts, not at its first step', () => {
    const ctx = makeCtx()
    ensureRunnerlessTracking(ctx, 'node')
    const session = ctx.testManager!.getOrEnsureTest()!
    startScenario(ctx, 'adds an item', {
      file: '/repo/features/cart.feature',
      featureName: 'Cart'
    })

    expect(session.state).toBe('passed')
    expect(ctx.testManager!.getOrEnsureTest()).not.toBe(session)
  })

  it('reports each Cucumber feature as a root of its own', () => {
    const ctx = makeCtx()
    startScenario(ctx, 'adds an item', {
      file: '/repo/features/cart.feature',
      featureName: 'Cart'
    })
    endScenario(ctx, 'passed')
    startScenario(ctx, 'pays', {
      file: '/repo/features/checkout.feature',
      featureName: 'Checkout'
    })
    endScenario(ctx, 'passed')

    expect(roots(ctx).map((s) => s.title)).toEqual(['Cart', 'Checkout'])
    expect(roots(ctx).map((s) => s.suites.map((sc) => sc.title))).toEqual([
      ['adds an item'],
      ['pays']
    ])
    expect(roots(ctx).map((s) => s.featureFile)).toEqual([
      '/repo/features/cart.feature',
      '/repo/features/checkout.feature'
    ])
  })
})
