import { describe, expect, it } from 'vitest'
import {
  SINGLE_TEST_REFUSAL,
  type Metadata,
  type PreservedAttempt
} from '@wdio/devtools-shared'

import { baselineStore } from '../src/baselineStore.js'
import { freshRun } from '../src/baseline/utils.js'
import {
  liveRunStatus,
  preservedRun,
  rerunRefusal,
  rerunRequest,
  testRun
} from '../src/live-run.js'
import type { TimeWindowNode } from '../src/baseline/types.js'

const T0 = 1_800_000_000_000

function node(
  uid: string,
  extra: Partial<TimeWindowNode> = {}
): TimeWindowNode {
  return { uid, kind: 'test', title: uid, childUids: [], ...extra }
}

describe('liveRunStatus', () => {
  it('counts a test without a state as pending and orders running before the rest', () => {
    const run = freshRun()
    run.nodes.set('suite', { uid: 'suite', kind: 'suite', childUids: ['a'] })
    run.nodes.set('a', node('a', { state: 'passed', start: T0 }))
    run.nodes.set(
      'b',
      node('b', { state: 'running', start: T0 + 2, end: T0 + 2 })
    )
    run.nodes.set('c', node('c'))
    const status = liveRunStatus(run, (uid) => uid === 'a', false)
    expect(status.tests.map((t) => [t.uid, t.state, t.preserved])).toEqual([
      ['b', 'running', false],
      ['a', 'passed', true],
      ['c', 'pending', false]
    ])
    expect(status.tests[0]!.end).toBeUndefined()
    expect(status.counts).toEqual({
      passed: 1,
      failed: 0,
      skipped: 0,
      pending: 1,
      running: 1
    })
  })
})

describe('liveRunStatus errors', () => {
  it('drops the terminal colours an assertion message carries', () => {
    const run = freshRun()
    run.nodes.set(
      'a',
      node('a', {
        state: 'failed',
        error: {
          message:
            'Expected: \u001b[32m"ok"\u001b[39m\nReceived: \u001b[31m"no"\u001b[39m'
        }
      })
    )
    expect(liveRunStatus(run, () => false, false).tests[0]!.error).toBe(
      'Expected: "ok"\nReceived: "no"'
    )
  })

  // Regression: Nightwatch and pytest report a failed test without its error, so the tool named none.
  it("takes the error of the failed test's last failed row when the test carries none", () => {
    const run = freshRun()
    run.nodes.set('a', node('a', { state: 'failed' }))
    run.nodes.set('b', node('b', { state: 'passed' }))
    const failed = (testUid: string, message: string) => ({
      command: 'click',
      args: [],
      timestamp: T0,
      testUid,
      error: { name: 'Error', message }
    })
    run.commands.push(failed('a', 'x'), failed('a', 'no'), failed('b', 'y'))
    expect(
      liveRunStatus(run, () => false, false).tests.map((t) => t.error)
    ).toEqual(['no', undefined])
  })

  // Regression: the error of a poll that a passing wait went on from was named as the test's.
  it('does not take the error of a poll its wait retried past', () => {
    const run = freshRun()
    run.nodes.set('a', node('a', { state: 'failed' }))
    const own = { args: [], timestamp: T0, testUid: 'a' }
    run.commands.push(
      { ...own, id: 1, command: 'waitForDisplayed' },
      {
        ...own,
        id: 2,
        parentId: 1,
        command: 'isDisplayed',
        error: { name: 'Error', message: 'stale poll' }
      }
    )
    expect(
      liveRunStatus(run, () => false, false).tests[0]!.error
    ).toBeUndefined()
  })
})

describe('testRun', () => {
  it('times a finished test from its own start', () => {
    const run = freshRun()
    run.nodes.set(
      'a',
      node('a', { state: 'failed', start: T0 + 500, end: T0 + 900 })
    )
    expect(testRun(run, 'a')?.startedAt).toBe(T0 + 500)
  })

  it('leaves out a test of another name that failed', () => {
    const run = freshRun()
    const at = { start: T0, end: T0 + 900 }
    run.nodes.set('a', node('a', { state: 'passed', ...at }))
    run.nodes.set('b', node('b', { state: 'failed', ...at }))
    expect([...testRun(run, 'a')!.nodes.keys()]).toEqual(['a'])
  })

  it('has no slice for a test still without an end', () => {
    const run = freshRun()
    run.nodes.set('a', node('a', { state: 'running', start: T0 }))
    expect(testRun(run, 'a')).toBeUndefined()
  })
})

describe('preservedRun', () => {
  it('carries the attempt as one test of its own', () => {
    const attempt: PreservedAttempt = {
      testUid: 't',
      scope: 'test',
      capturedAt: T0 + 5000,
      window: { start: T0, end: T0 + 1000 },
      test: { title: 'logs in', file: '/spec.ts', state: 'failed' },
      commands: [{ command: 'click', args: [], timestamp: T0 + 10 }],
      consoleLogs: [],
      networkRequests: [],
      mutations: [],
      sources: { '/spec.ts': 'it()' }
    }
    const run = preservedRun(attempt, { sessionId: 's' } as Metadata)
    expect(run.startedAt).toBe(T0)
    expect(run.metadata?.sessionId).toBe('s')
    expect([...run.nodes.values()]).toEqual([
      expect.objectContaining({
        uid: 't',
        kind: 'test',
        start: T0,
        end: T0 + 1000,
        state: 'failed'
      })
    ])
  })
})

describe('rerunRequest', () => {
  it("keeps a scenario's feature file and line, which a Cucumber rerun filters on", () => {
    baselineStore.resetActiveRun()
    baselineStore.recordEvent('suites', [
      {
        f: {
          uid: 'f',
          title: 'feature',
          tests: [
            {
              uid: 's1',
              title: 'logs in',
              featureFile: '/features/login.feature',
              featureLine: 12
            }
          ],
          suites: []
        }
      }
    ])
    const scenario = baselineStore.activeRun().nodes.get('s1')
    expect(scenario).toBeDefined()
    const metadata = { options: { framework: 'cucumber' } } as Metadata
    expect(
      rerunRequest(scenario!, { metadata, nodes: new Map() })
    ).toMatchObject({
      uid: 's1',
      entryType: 'test',
      label: 'logs in',
      featureFile: '/features/login.feature',
      featureLine: 12,
      framework: 'cucumber',
      runAll: false
    })
  })
})

describe('rerunRefusal and a suite rerun', () => {
  const steps = node('step', { title: 'I log in' })
  const scenario: TimeWindowNode = {
    uid: 'scenario',
    kind: 'suite',
    title: 'logs in',
    file: '/features/login.feature',
    childUids: ['step']
  }
  const feature: TimeWindowNode = {
    uid: 'feature',
    kind: 'suite',
    title: 'Login',
    childUids: ['scenario']
  }
  const nodes = new Map(
    [steps, scenario, feature].map((each) => [each.uid, each])
  )
  const cucumber = { options: { framework: 'cucumber' } } as Metadata

  it('refuses a Cucumber step, as the dashboard does, and lets its scenario run', () => {
    expect(rerunRefusal(steps, cucumber)).toBe(SINGLE_TEST_REFUSAL)
    expect(rerunRefusal(scenario, cucumber)).toBeUndefined()
    expect(rerunRefusal(steps, { runner: 'mocha' } as Metadata)).toBeUndefined()
  })

  it('reruns a scenario as a suite, and a feature as a whole', () => {
    expect(rerunRequest(scenario, { metadata: cucumber, nodes })).toMatchObject(
      {
        uid: 'scenario',
        entryType: 'suite',
        fullTitle: 'logs in',
        specFile: '/features/login.feature',
        suiteType: 'suite'
      }
    )
    expect(rerunRequest(feature, { metadata: cucumber, nodes }).suiteType).toBe(
      'feature'
    )
  })

  it('takes the spec file from the call site when the node names none', () => {
    const test = node('t', { callSource: '/specs/a.e2e.ts:12:3' })
    expect(
      rerunRequest(test, { metadata: undefined, nodes: new Map() }).specFile
    ).toBe('/specs/a.e2e.ts')
  })
})

describe('the suite a test is in', () => {
  it("names a step's scenario, which is what a Cucumber rerun takes", () => {
    const run = freshRun()
    run.nodes.set('scenario', {
      uid: 'scenario',
      kind: 'suite',
      childUids: ['step']
    })
    run.nodes.set('step', node('step', { state: 'failed' }))
    expect(liveRunStatus(run, () => false, true).tests[0]!.parent).toBe(
      'scenario'
    )
  })
})

describe('testRun of a test still running', () => {
  it('is undefined even when the adapter stamped its end with its start', () => {
    const run = freshRun()
    run.nodes.set('a', node('a', { state: 'running', start: T0, end: T0 }))
    expect(testRun(run, 'a')).toBeUndefined()
  })

  // Regression: a suite counted as failed, so as finished, from its first failed test on.
  it.each([undefined, 'failed' as const])(
    'is undefined for its suite too once another test failed, with a suite state of %s',
    (state) => {
      const run = freshRun()
      const suite = { uid: 's', kind: 'suite' as const, childUids: ['a', 'b'] }
      run.nodes.set('s', { ...suite, start: T0, ...(state ? { state } : {}) })
      run.nodes.set('a', node('a', { state: 'failed', start: T0, end: T0 + 5 }))
      run.nodes.set('b', node('b', { state: 'running', start: T0 + 6 }))
      expect(testRun(run, 's')).toBeUndefined()
      expect(testRun(run, 'a')).toBeDefined()

      run.nodes.set('b', node('b', { state: 'passed', start: T0, end: T0 + 9 }))
      expect(testRun(run, 's')).toBeDefined()
    }
  )
})
