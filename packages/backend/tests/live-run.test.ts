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
})
