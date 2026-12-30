import { describe, it, expect } from 'vitest'

import {
  computeSuiteSummary,
  deriveRunStatus,
  runProgress,
  type SuiteSummary
} from '../src/components/sidebar/suite-summary.js'
import type {
  SuiteStatsFragment,
  TestStatsFragment
} from '../src/controller/types.js'

type SuiteChunks = Array<Record<string, SuiteStatsFragment>>

const test = (
  uid: string,
  overrides: Record<string, unknown> = {}
): TestStatsFragment =>
  ({
    uid,
    title: uid,
    fullTitle: uid,
    state: 'passed',
    ...overrides
  }) as never as TestStatsFragment

const suite = (
  uid: string,
  overrides: Record<string, unknown> = {}
): SuiteStatsFragment =>
  ({
    uid,
    title: uid,
    state: 'passed',
    tests: [],
    suites: [],
    ...overrides
  }) as never as SuiteStatsFragment

const chunks = (...suites: SuiteStatsFragment[]): SuiteChunks =>
  suites.map((s) => ({ [s.uid]: s }))

const summary = (overrides: Partial<SuiteSummary>): SuiteSummary => ({
  passed: 0,
  failed: 0,
  running: 0,
  skipped: 0,
  queued: 0,
  pending: 0,
  total: 0,
  ...overrides
})

describe('computeSuiteSummary', () => {
  it('counts a suite a rerun has emptied, while it runs and when it fails to load', () => {
    const emptied = (state: 'running' | 'failed' | 'passed') =>
      computeSuiteSummary([
        {
          login: { uid: 'login', title: 'login', state, tests: [], suites: [] }
        }
      ] as unknown as Parameters<typeof computeSuiteSummary>[0])

    expect(emptied('running')).toEqual(summary({ running: 1, total: 1 }))
    expect(emptied('failed')).toEqual(summary({ failed: 1, total: 1 }))
    expect(emptied('passed')).toEqual(summary({}))
  })

  it('returns an empty summary for undefined input', () => {
    expect(computeSuiteSummary(undefined)).toEqual(summary({}))
  })

  it('counts leaf tests by state across nested suites', () => {
    const input = chunks(
      suite('root', {
        tests: [test('t1'), test('t2', { state: 'failed' })],
        suites: [
          suite('child', {
            tests: [
              test('c1', { state: 'running' }),
              test('c2', { state: 'skipped' }),
              test('c3', { state: 'pending' })
            ]
          })
        ]
      })
    )
    // `c3` is REPORTED pending, so it counts as queued — the run reached it.
    // `pending` is reserved for entries nothing has reported on at all, which
    // the next test covers with an undefined state.
    expect(computeSuiteSummary(input)).toEqual(
      summary({
        passed: 1,
        failed: 1,
        running: 1,
        skipped: 1,
        queued: 1,
        total: 5
      })
    )
  })

  it('treats missing/undefined state as pending', () => {
    const input = chunks(
      suite('root', { tests: [test('t1', { state: undefined })] })
    )
    expect(computeSuiteSummary(input)).toEqual(
      summary({ pending: 1, total: 1 })
    )
  })

  it('does not double-count nested suites present in the flat registry', () => {
    const child = suite('child', { parent: 'root', tests: [test('c1')] })
    const root = suite('root', { tests: [test('t1')], suites: [child] })
    // The registry holds both root and child; child carries a parent so it is
    // only counted via recursion from root, not as its own root.
    const input: SuiteChunks = [{ root }, { child }]
    expect(computeSuiteSummary(input)).toEqual(summary({ passed: 2, total: 2 }))
  })

  it('skips undefined registry entries without throwing', () => {
    const input = chunks(suite('root', { tests: [test('t1')] }))
    ;(input[0] as Record<string, unknown>)['ghost'] = undefined
    expect(computeSuiteSummary(input)).toEqual(summary({ passed: 1, total: 1 }))
  })
})

describe('deriveRunStatus', () => {
  it('is idle when there are no tests', () => {
    expect(deriveRunStatus(summary({}))).toBe('idle')
  })

  it('is idle when every test is still pending (never run)', () => {
    expect(deriveRunStatus(summary({ pending: 3, total: 3 }))).toBe('idle')
  })

  it('is running when a test is running', () => {
    expect(deriveRunStatus(summary({ running: 1, passed: 2, total: 3 }))).toBe(
      'running'
    )
  })

  it('is running when terminal results coexist with pending ones', () => {
    expect(deriveRunStatus(summary({ passed: 2, pending: 1, total: 3 }))).toBe(
      'running'
    )
  })

  it('is failed when a finished run has any failure', () => {
    expect(deriveRunStatus(summary({ passed: 2, failed: 1, total: 3 }))).toBe(
      'failed'
    )
  })

  it('is passed when every test finished without failure', () => {
    expect(deriveRunStatus(summary({ passed: 3, total: 3 }))).toBe('passed')
  })

  it('prefers running over a stale failure count from a prior run', () => {
    expect(deriveRunStatus(summary({ failed: 1, running: 1, total: 2 }))).toBe(
      'running'
    )
  })
})

describe('runProgress', () => {
  const done = chunks(
    suite('login', { file: '/a.ts', tests: [test('a'), test('b')] })
  )

  it('counts the tests of files that have yet to run, and stays running between two', () => {
    const { summary, status } = runProgress(done, {
      files: { '/a.ts': 2, '/b.ts': 3 }
    })
    expect(status).toBe('running')
    expect(summary).toMatchObject({ passed: 2, total: 5, pending: 3 })
  })

  it("goes by a file's own tests when it has more than were read in it", () => {
    const { summary } = runProgress(done, { files: { '/a.ts': 1 } })
    expect(summary.total).toBe(2)
  })

  it('expects no more tests of a file that failed to load', () => {
    const broken = chunks(
      suite('login', { file: '/a.ts', tests: [test('a')] }),
      suite('menu', { file: '/b.ts', state: 'failed', tests: [] })
    )
    const { summary } = runProgress(broken, {
      files: { '/a.ts': 1, '/b.ts': 5 }
    })
    expect(summary).toMatchObject({ passed: 1, failed: 1, total: 2 })
  })

  it('goes by the reported tests alone once the run is over', () => {
    const { summary, status } = runProgress(done, undefined)
    expect(status).toBe('passed')
    expect(summary.total).toBe(2)
  })

  it('has nothing to show before a file reports', () => {
    expect(runProgress([], { files: { '/a.ts': 2 } }).summary.total).toBe(0)
  })
})
