import { describe, expect, it } from 'vitest'

import { FailureWatch } from '../src/controller/failure-watch.js'
import type { SuiteStatsFragment } from '../src/controller/types.js'

const run = (...states: string[]) => [
  {
    s: {
      uid: 's',
      title: 's',
      tests: states.map((state, at) => ({ uid: `t${at}`, title: 't', state }))
    } as unknown as SuiteStatsFragment
  }
]

describe('FailureWatch', () => {
  it('reports the first failure of a run once', () => {
    const watch = new FailureWatch()

    expect(
      [
        undefined,
        run('running', 'pending'),
        run('failed', 'running'),
        run('failed', 'running'),
        run('failed', 'failed')
      ].map((suites) => watch.isFirstFailure(suites))
    ).toEqual([false, false, true, false, false])
  })

  it('reports again when a rerun of a failed test fails, whatever else had failed', () => {
    const watch = new FailureWatch()
    watch.isFirstFailure(run('failed', 'failed'))

    expect(watch.isFirstFailure(run('running', 'failed'))).toBe(false)
    expect(watch.isFirstFailure(run('failed', 'failed'))).toBe(true)
  })

  // Regression: only a failed test's rerun counted as a new run.
  it('reports when a rerun of a passed test fails while another failure stands', () => {
    const watch = new FailureWatch()
    watch.isFirstFailure(run('failed', 'passed'))

    expect(watch.isFirstFailure(run('failed', 'running'))).toBe(false)
    expect(watch.isFirstFailure(run('failed', 'failed'))).toBe(true)
  })

  it('stays quiet for a run that passes', () => {
    const watch = new FailureWatch()

    expect(watch.isFirstFailure(run('passed', 'skipped'))).toBe(false)
  })
})
