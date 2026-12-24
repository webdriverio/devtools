import { beforeEach, describe, expect, it } from 'vitest'

import { baselineStore } from '../../src/baselineStore.js'

const SUITE_UID = 'suite-1'
const TEST_UID = 'test-1'

type State = 'passed' | 'failed' | 'running' | 'skipped'

/** The suites frame an adapter sends for one attempt of TEST_UID. */
function attempt(start: number, state: State, end?: number) {
  return [
    {
      [SUITE_UID]: {
        uid: SUITE_UID,
        title: 'Suite',
        file: '/spec.ts',
        start,
        end,
        tests: [
          {
            uid: TEST_UID,
            title: 'logs in',
            fullTitle: 'Suite logs in',
            start,
            end,
            state
          }
        ],
        suites: []
      }
    }
  ]
}

/** Runs and preserves a failed attempt over [1000, 1100]. */
function preserveFailure() {
  baselineStore.recordEvent('suites', attempt(1000, 'running'))
  baselineStore.recordEvent('commands', [
    { timestamp: 1050, command: 'click', args: [], testUid: TEST_UID }
  ])
  baselineStore.recordEvent('suites', attempt(1000, 'failed', 1100))
  expect(baselineStore.preserve(TEST_UID, 'test')).toBeDefined()
}

/** One rerun attempt as the adapter reports it: started, then ended. */
function rerun(start: number, state: 'passed' | 'failed') {
  baselineStore.recordEvent('suites', attempt(start, 'running'))
  baselineStore.recordEvent('commands', [
    { timestamp: start + 50, command: 'click', args: [], testUid: TEST_UID }
  ])
  return baselineStore.recordEvent('suites', attempt(start, state, start + 100))
}

describe('baselineStore rerun outcomes', () => {
  beforeEach(() => {
    baselineStore.resetActiveRun()
    baselineStore.clearAll()
  })

  it('records a replayed rerun under replayed once its test ends, and returns the updated baseline', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, true)

    baselineStore.recordEvent('suites', attempt(2000, 'running'))
    expect(baselineStore.get(TEST_UID)?.rerunOutcomes).toBeUndefined()
    const updated = baselineStore.recordEvent(
      'suites',
      attempt(2000, 'failed', 2100)
    )

    expect(updated?.rerunOutcomes).toEqual({
      replayed: { status: 'failed', finishedAt: 2100 }
    })
    expect(baselineStore.get(TEST_UID)).toEqual(updated)
  })

  it('keeps the latest finished rerun of each kind side by side', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, true)
    rerun(2000, 'failed')
    baselineStore.trackRerun(TEST_UID, false)
    rerun(3000, 'passed')
    baselineStore.trackRerun(TEST_UID, false)
    rerun(4000, 'failed')

    expect(baselineStore.get(TEST_UID)?.rerunOutcomes).toEqual({
      replayed: { status: 'failed', finishedAt: 2100 },
      live: { status: 'failed', finishedAt: 4100 }
    })
  })

  it('takes the error of the last failed row when the adapter reports the outcome alone', () => {
    const run = (start: number, message: string) => {
      baselineStore.recordEvent('suites', attempt(start, 'running'))
      baselineStore.recordEvent('commands', [
        {
          timestamp: start + 50,
          command: 'assert.equal',
          args: [],
          testUid: TEST_UID,
          error: { name: 'AssertionError', message }
        }
      ])
      return baselineStore.recordEvent(
        'suites',
        attempt(start, 'failed', start + 100)
      )
    }
    run(1000, 'got erik')
    expect(baselineStore.preserve(TEST_UID, 'test')?.test.error?.message).toBe(
      'got erik'
    )
    baselineStore.trackRerun(TEST_UID, true)
    expect(run(2000, 'got anna')?.rerunOutcomes?.replayed?.message).toBe(
      'got anna'
    )
    // Nightwatch sends the row of a failed assertion once its test has ended.
    rerun(3000, 'failed')
    const late = baselineStore.recordEvent('commands', [
      {
        timestamp: 3060,
        command: 'assert.equal',
        args: [],
        testUid: TEST_UID,
        error: { name: 'AssertionError', message: 'got late' }
      }
    ])
    expect(late?.rerunOutcomes?.replayed?.message).toBe('got late')
  })

  it('takes the last attempt when the framework retries the rerun', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, false)
    rerun(2000, 'failed')
    rerun(3000, 'passed')

    expect(baselineStore.get(TEST_UID)?.rerunOutcomes?.live).toEqual({
      status: 'passed',
      finishedAt: 3100
    })
  })

  it('reports an outcome once, not again when the same end is re-sent', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, true)
    expect(rerun(2000, 'passed')).toBeDefined()

    expect(
      baselineStore.recordEvent('suites', attempt(2000, 'passed', 2100))
    ).toBeUndefined()
  })

  it('ignores the attempt from before the launch', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, true)

    expect(
      baselineStore.recordEvent('suites', attempt(1000, 'failed', 1100))
    ).toBeUndefined()
    expect(baselineStore.get(TEST_UID)?.rerunOutcomes).toBeUndefined()
  })

  it('records nothing for a plain run, or a run of a test with no baseline', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, undefined)
    rerun(2000, 'passed')
    baselineStore.trackRerun('other-test', true)
    rerun(3000, 'passed')

    expect(baselineStore.get(TEST_UID)?.rerunOutcomes).toBeUndefined()
  })

  it('records nothing for a test still running or one that ended skipped', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, true)
    baselineStore.recordEvent('suites', attempt(2000, 'running', 2100))
    baselineStore.recordEvent('suites', attempt(3000, 'skipped', 3100))

    expect(baselineStore.get(TEST_UID)?.rerunOutcomes).toBeUndefined()
  })

  it('keeps the outcomes when the next rerun marks its kind', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, true)
    rerun(2000, 'failed')

    baselineStore.setNetworkReplayed(TEST_UID, false)

    expect(baselineStore.get(TEST_UID)?.rerunOutcomes?.replayed?.status).toBe(
      'failed'
    )
  })

  it('starts a replaced baseline without outcomes, and does not credit it with the rerun in flight', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, true)
    rerun(2000, 'passed')

    expect(baselineStore.preserve(TEST_UID, 'test')?.rerunOutcomes).toBe(
      undefined
    )
    rerun(3000, 'failed')
    expect(baselineStore.get(TEST_UID)?.rerunOutcomes).toBeUndefined()
  })

  it('forgets the outcomes when the test is preserved again', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, false)
    rerun(2000, 'passed')

    expect(baselineStore.clear(TEST_UID)).toBe(true)
    preserveFailure()
    rerun(3000, 'failed')

    expect(baselineStore.get(TEST_UID)?.rerunOutcomes).toBeUndefined()
  })

  it('records nothing from a run the dashboard did not launch', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, true)
    rerun(2000, 'failed')

    baselineStore.untrackRerun()
    rerun(3000, 'passed')

    expect(baselineStore.get(TEST_UID)?.rerunOutcomes).toEqual({
      replayed: { status: 'failed', finishedAt: 2100 }
    })
  })

  it('records nothing for a rerun launched while the test is still running', () => {
    preserveFailure()
    baselineStore.trackRerun(TEST_UID, true)
    baselineStore.recordEvent('suites', attempt(2000, 'running'))

    baselineStore.trackRerun(TEST_UID, false)
    baselineStore.recordEvent('suites', attempt(2000, 'failed', 2100))

    expect(baselineStore.get(TEST_UID)?.rerunOutcomes).toBeUndefined()
  })

  it("reads a suite baseline's outcome from its tests when the suite carries no state", () => {
    preserveFailure()
    expect(baselineStore.preserve(SUITE_UID, 'suite')).toBeDefined()
    baselineStore.trackRerun(SUITE_UID, true)

    rerun(2000, 'passed')

    expect(baselineStore.get(SUITE_UID)?.rerunOutcomes).toEqual({
      replayed: { status: 'passed', finishedAt: 2100 }
    })
  })
})
