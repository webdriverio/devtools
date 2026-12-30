import { describe, it, expect } from 'vitest'

import {
  canonicalKey,
  canonicalizeUids,
  mergeTests,
  mergeChildSuites,
  mergeSuite,
  noteTestWorkers,
  rootSuitesOf,
  suiteMapOf,
  type MergeContext
} from '../src/controller/suite-merge.js'
import type {
  SuiteStatsFragment,
  TestStatsFragment
} from '../src/controller/types.js'

const ctx = (override: Partial<MergeContext> = {}): MergeContext => ({
  activeRerunUids: undefined,
  activeRerunSuiteUid: undefined,
  ...override
})

// Tests use `number` start/end values for terseness — the fragment types
// declare `Date` (from @wdio/reporter), but the merge logic only compares
// via `getTimestamp` which accepts both shapes. Cast through `as never` to
// bypass the structural mismatch.
const test = (
  uid: string,
  overrides: Record<string, unknown> = {}
): TestStatsFragment =>
  ({
    uid,
    title: uid,
    fullTitle: uid,
    state: 'passed',
    start: 1000,
    end: 2000,
    ...overrides
  }) as never as TestStatsFragment

const suite = (
  uid: string,
  overrides: Record<string, unknown> = {}
): SuiteStatsFragment =>
  ({
    uid,
    title: uid,
    fullTitle: uid,
    state: 'passed',
    start: 1000,
    end: 2000,
    tests: [],
    suites: [],
    ...overrides
  }) as never as SuiteStatsFragment

describe('noteTestWorkers', () => {
  it('names the worker on every test, and a merge keeps it', () => {
    const suites = [
      {
        uid: 's',
        tests: [{ uid: 'a' }],
        suites: [{ uid: 'inner', tests: [{ uid: 'b' }] }]
      }
    ]
    noteTestWorkers(suites, 2)
    const later = { uid: 's', tests: [{ uid: 'c', worker: 3 }] }
    const merged = mergeSuite(suites[0], later, {})
    expect(merged.tests).toMatchObject([{ worker: 2 }, { worker: 3 }])
    expect(merged.suites![0].tests).toMatchObject([{ worker: 2 }])
  })
})

describe('canonicalKey', () => {
  it('builds a stable key from file + featureLine + fullTitle', () => {
    expect(
      canonicalKey({
        uid: 'a',
        file: '/path/login.feature',
        featureFile: '/path/login.feature',
        featureLine: 5,
        fullTitle: 'logs in'
      } as TestStatsFragment)
    ).toBe('/path/login.feature::/path/login.feature:5::logs in')
  })

  it('returns undefined when there is nothing to key on', () => {
    expect(canonicalKey({ uid: 'a' } as TestStatsFragment)).toBeUndefined()
  })

  it('falls back from fullTitle to title', () => {
    expect(
      canonicalKey({
        uid: 'a',
        file: '/x.ts',
        title: 'fallback'
      } as TestStatsFragment)
    ).toBe('/x.ts:::::fallback')
  })
})

describe('canonicalizeUids', () => {
  it('rewrites incoming uid to existing uid when canonical keys match', () => {
    const prev = [test('old-uid', { file: '/a.ts', fullTitle: 'login' })]
    const next = [test('new-uid', { file: '/a.ts', fullTitle: 'login' })]
    const result = canonicalizeUids(prev, next)
    expect(result[0]?.uid).toBe('old-uid')
  })

  it('leaves uid alone when canonical key does not match', () => {
    const prev = [test('old', { file: '/a.ts', fullTitle: 'login' })]
    const next = [test('new', { file: '/b.ts', fullTitle: 'logout' })]
    expect(canonicalizeUids(prev, next)[0]?.uid).toBe('new')
  })

  it('short-circuits when either side is empty', () => {
    expect(canonicalizeUids([], [test('x')])).toEqual([test('x')])
    expect(canonicalizeUids([test('x')], [])).toEqual([])
  })
})

describe('mergeTests', () => {
  it('replaces a test on rerun (different start time)', () => {
    const prev = [test('t1', { state: 'failed', start: 1000, end: 2000 })]
    const next = [test('t1', { state: 'passed', start: 5000, end: 6000 })]
    const merged = mergeTests(prev, next, ctx())
    expect(merged[0]?.state).toBe('passed')
    expect(merged[0]?.start).toBe(5000)
  })

  it('shallow-merges when start times match (normal update)', () => {
    const prev = [test('t1', { state: 'running', start: 1000, end: undefined })]
    const next = [test('t1', { state: 'passed', start: 1000, end: 2000 })]
    const merged = mergeTests(prev, next, ctx())
    expect(merged[0]?.state).toBe('passed')
    expect(merged[0]?.end).toBe(2000)
  })

  // Regression: in a parallel run, a test another worker was still running stayed on its spinner for good.
  it('takes the result of a sibling that was still running when the rerun began', () => {
    const merged = mergeTests(
      [
        test('target', { state: 'running', start: 5000 }),
        test('elsewhere', { state: 'running', start: 1000 }),
        test('queued', { state: 'pending' })
      ],
      [
        test('elsewhere', { state: 'failed', start: 1000 }),
        test('queued', { state: 'running', start: 6000 })
      ],
      { activeRerunUids: new Set(['target']) }
    )
    expect(merged.map((t) => [t.uid, t.state])).toEqual([
      ['target', 'running'],
      ['elsewhere', 'failed'],
      ['queued', 'running']
    ])
  })

  it('freezes sibling tests during a single-test rerun', () => {
    const prev = [
      test('target', { state: 'failed', start: 1000 }),
      test('sibling', { state: 'passed', start: 1000 })
    ]
    const next = [
      test('target', { state: 'running', start: 5000 }),
      test('sibling', { state: 'pending', start: 5000 })
    ]
    const merged = mergeTests(
      prev,
      next,
      ctx({ activeRerunUids: new Set(['target']) })
    )
    const sibling = merged.find((t) => t.uid === 'sibling')!
    expect(sibling.state).toBe('passed')
    expect(sibling.start).toBe(1000)
  })

  it('preserves existing record when incoming test is pending on a rerun', () => {
    // Mid-rerun: backend sends all tests as 'pending' first. Untouched tests
    // must keep their previous results (state, end, start) so future updates
    // for this run still get detected as a rerun via start-time mismatch.
    const prev = [test('target', { state: 'failed', start: 1000, end: 2000 })]
    const next = [test('target', { state: 'pending', start: 5000 })]
    const merged = mergeTests(
      prev,
      next,
      ctx({ activeRerunUids: new Set(['target']) })
    )
    expect(merged[0]?.state).toBe('failed')
    expect(merged[0]?.start).toBe(1000)
    expect(merged[0]?.end).toBe(2000)
  })

  it('inserts a brand-new test', () => {
    expect(mergeTests([], [test('new')], ctx())[0]?.uid).toBe('new')
  })
})

describe('mergeSuite', () => {
  it('derives state="passed" only when all children are terminal', () => {
    const existing = suite('s', { state: undefined, tests: [], suites: [] })
    const incoming = suite('s', {
      state: undefined,
      tests: [test('t1', { state: 'passed' }), test('t2', { state: 'passed' })],
      suites: []
    })
    expect(mergeSuite(existing, incoming, ctx()).state).toBe('passed')
  })

  it('derives state="failed" when any child failed', () => {
    const existing = suite('s', { state: undefined, tests: [], suites: [] })
    const incoming = suite('s', {
      state: undefined,
      tests: [test('t1', { state: 'failed' }), test('t2', { state: 'passed' })],
      suites: []
    })
    expect(mergeSuite(existing, incoming, ctx()).state).toBe('failed')
  })

  it('keeps state="running" when children are still in-progress and incoming is pending', () => {
    const existing = suite('s', { state: 'passed', tests: [], suites: [] })
    const incoming = suite('s', {
      state: 'pending',
      tests: [test('t1', { state: 'running' })],
      suites: []
    })
    expect(mergeSuite(existing, incoming, ctx()).state).toBe('running')
  })

  it('marks stale child suites as pending on full-feature rerun', () => {
    // Feature suite re-emits with state='pending', no children yet. The stale
    // scenario suites from the previous run must show a spinner, not their
    // old passed/failed icons.
    const oldChild = suite('scenario-1', { state: 'passed' })
    const existing = suite('feature', { suites: [oldChild] })
    const incoming = suite('feature', {
      state: 'pending',
      tests: [],
      suites: [suite('scenario-1', { state: 'passed' })]
    })
    const merged = mergeSuite(existing, incoming, ctx())
    expect(merged.suites?.[0]?.state).toBe('pending')
    expect(merged.suites?.[0]?.end).toBeUndefined()
  })

  it('keeps sibling scenarios with their terminal state during a child-scenario rerun', () => {
    // Scenario 2 is being rerun; the feature suite is re-emitted with
    // state='pending' but scenario 1's state must stay 'passed'.
    const existing = suite('feature', {
      suites: [
        suite('scenario-1', { state: 'passed' }),
        suite('scenario-2', { state: 'failed' })
      ]
    })
    const incoming = suite('feature', {
      state: 'pending',
      suites: [
        suite('scenario-1', { state: 'passed' }),
        suite('scenario-2', { state: 'failed' })
      ]
    })
    const merged = mergeSuite(
      existing,
      incoming,
      ctx({ activeRerunSuiteUid: 'scenario-2' })
    )
    expect(merged.suites?.find((s) => s.uid === 'scenario-1')?.state).toBe(
      'passed'
    )
  })

  it('keeps a sibling child suite settled during a single-test rerun', () => {
    // pytest's tree puts a class suite beside a module-level test. Rerunning
    // that test re-emits the file suite as 'pending' with only the one test it
    // collected — the class is never mentioned again, so flipping it to
    // 'pending' left it spinning for the rest of the session with all of its
    // own tests still showing green. Sibling TESTS are already frozen by
    // mergeTests; this is the same rule for the other kind of sibling.
    const existing = suite('file.py', {
      tests: [test('file.py::test_module_level')],
      suites: [
        suite('file.py::TestLogin', {
          state: 'passed',
          tests: [test('file.py::TestLogin::test_valid')]
        })
      ]
    })
    const incoming = suite('file.py', {
      state: 'pending',
      tests: [test('file.py::test_module_level', { state: 'pending' })],
      suites: []
    })

    const merged = mergeSuite(
      existing,
      incoming,
      ctx({ activeRerunUids: new Set(['file.py::test_module_level']) })
    )

    const cls = merged.suites?.find((s) => s.uid === 'file.py::TestLogin')
    expect(cls?.state).toBe('passed')
    expect(cls?.end).toBeDefined()
  })

  it('strips undefined/null state from incoming to preserve existing state', () => {
    const existing = suite('s', { state: 'passed' })
    const incoming = suite('s', {
      state: undefined as never,
      tests: [test('t', { state: 'passed' })]
    })
    // Existing state preserved because the merge derives 'passed' from
    // children (all terminal), but the key behavior is that incoming
    // state=undefined doesn't clobber existing 'passed'.
    expect(mergeSuite(existing, incoming, ctx()).state).toBe('passed')
  })

  it('drops the failed attempt of a retried scenario, its failed hook row included', () => {
    const existing = suite('scenario', {
      state: undefined,
      retries: 0,
      tests: [
        test('hook-before', { state: 'failed', title: 'Before' }),
        test('step-1', { state: 'skipped' })
      ]
    })
    const incoming = suite('scenario', {
      state: undefined,
      retries: 1,
      tests: [test('step-1', { state: 'passed', start: 3000, end: 4000 })]
    })
    const merged = mergeSuite(existing, incoming, ctx())
    expect(merged.tests?.map((t) => [t.uid, t.state])).toEqual([
      ['step-1', 'passed']
    ])
    expect(merged.state).toBe('passed')
    // Later updates of the same attempt merge as before.
    const next = suite('scenario', {
      state: undefined,
      retries: 1,
      tests: [test('step-2', { state: 'passed', start: 4000, end: 5000 })]
    })
    expect(mergeSuite(merged, next, ctx()).tests?.map((t) => t.uid)).toEqual([
      'step-1',
      'step-2'
    ])
  })
  it('drops a failed hook row when its suite runs again, keeping the steps until they report', () => {
    const existing = suite('scenario', {
      state: undefined,
      tests: [
        test('hook-before', { state: 'failed', title: 'Before', hook: true }),
        test('step-1', { state: 'skipped' })
      ]
    })
    // A fresh CLI run: same uid, new start, retries back at 0, and the hook now passes.
    const incoming = suite('scenario', {
      state: undefined,
      start: 5000,
      end: undefined,
      tests: [test('step-1', { state: 'passed', start: 5000, end: 6000 })]
    })
    const merged = mergeSuite(existing, incoming, ctx())
    expect(merged.tests?.map((t) => [t.uid, t.state])).toEqual([
      ['step-1', 'passed']
    ])
    expect(merged.state).toBe('passed')
  })

  it('keeps a failed hook row across updates of the same run', () => {
    const existing = suite('scenario', {
      state: undefined,
      end: undefined,
      tests: [test('hook-before', { state: 'failed', hook: true })]
    })
    const incoming = suite('scenario', {
      state: undefined,
      tests: [test('step-1', { state: 'skipped' })]
    })
    expect(
      mergeSuite(existing, incoming, ctx()).tests?.map((t) => t.uid)
    ).toEqual(['hook-before', 'step-1'])
  })
})

describe('mergeChildSuites', () => {
  it('combines existing + incoming suites by uid', () => {
    const existing = [suite('a'), suite('b')]
    const incoming = [suite('b', { state: 'failed' }), suite('c')]
    const merged = mergeChildSuites(existing, incoming, ctx())
    const uids = merged.map((s) => s.uid).sort()
    expect(uids).toEqual(['a', 'b', 'c'])
    expect(merged.find((s) => s.uid === 'b')?.state).toBe('failed')
  })

  it('canonicalizes uids before merging so rerun-renamed scenarios match', () => {
    const existing = [
      suite('original', { file: '/f.feature', fullTitle: 'A scenario' })
    ]
    const incoming = [
      suite('renamed', { file: '/f.feature', fullTitle: 'A scenario' })
    ]
    const merged = mergeChildSuites(existing, incoming, ctx())
    expect(merged).toHaveLength(1)
    expect(merged[0]?.uid).toBe('original')
  })
})

describe('suiteMapOf', () => {
  it('keys each root suite by its chunk key, skipping entries with no uid', () => {
    const a = suite('a')
    const b = suite('b')
    const map = suiteMapOf([{ a }, { b, ghost: {} as SuiteStatsFragment }])

    expect([...map.entries()]).toEqual([
      ['a', a],
      ['b', b]
    ])
  })
})

describe('rootSuitesOf', () => {
  it('lists incoming root suites in order, skipping empty chunks and uid-less entries', () => {
    const a = suite('a')
    const b = suite('b')

    expect(
      rootSuitesOf([{ a }, undefined, { ghost: {} as SuiteStatsFragment, b }])
    ).toEqual([a, b])
  })
})
