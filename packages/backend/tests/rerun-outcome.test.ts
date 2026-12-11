import { describe, it, expect } from 'vitest'
import type { PreservedAttempt } from '@wdio/devtools-shared'

import { RerunTracker, withReplayKind } from '../src/baseline/rerun-outcome.js'
import type { TimeWindowNode } from '../src/baseline/types.js'

const UID = 'spec::greets'
const baseline = {
  testUid: UID,
  scope: 'test',
  capturedAt: 1,
  window: { start: 0, end: 100 },
  test: { state: 'failed' },
  commands: [],
  consoleLogs: [],
  networkRequests: [],
  mutations: [],
  sources: {}
} as PreservedAttempt
const DIVERGENCE = {
  check: 'dom' as const,
  message: 'The page after answer GET /user differs from the recording'
}

const node = (start: number, end?: number): TimeWindowNode => ({
  uid: UID,
  kind: 'test',
  start,
  end,
  state: end === undefined ? 'running' : 'passed',
  childUids: []
})

/** The rerun's own test, started after the launch and still running. */
const RUNNING = new Map([[UID, node(200)]])

function rerun(strict: boolean, report?: unknown) {
  const tracker = new RerunTracker()
  tracker.track(UID, true, node(0, 100), true, strict)
  if (report !== undefined) {
    tracker.reported(report, RUNNING)
  }
  return tracker.record(
    new Map([[UID, baseline]]),
    new Map([[UID, node(200, 300)]])
  )?.rerunOutcomes?.replayed
}

describe('RerunTracker for a strict replay', () => {
  it('records the replay as strict, with where it first left the recording', () => {
    expect(rerun(true, { divergence: DIVERGENCE })).toEqual({
      status: 'passed',
      finishedAt: 300,
      strict: true,
      divergence: DIVERGENCE
    })
  })

  it('records a strict replay that followed the recording as strict alone', () => {
    expect(rerun(true, {})).toEqual({
      status: 'passed',
      finishedAt: 300,
      strict: true
    })
  })

  it('does not call a replay strict when its worker never reported a check', () => {
    expect(rerun(true)).toEqual({ status: 'passed', finishedAt: 300 })
  })

  it('ignores a report for a loose replay, and a report that is not one', () => {
    expect(rerun(false, { divergence: DIVERGENCE })).toEqual({
      status: 'passed',
      finishedAt: 300
    })
    expect(
      rerun(true, { divergence: { check: 'colour', message: 'x' } })
    ).toEqual({ status: 'passed', finishedAt: 300 })
  })

  it('keeps the first divergence a rerun reported', () => {
    const tracker = new RerunTracker()
    tracker.track(UID, true, node(0, 100), true, true)
    tracker.reported({ divergence: DIVERGENCE }, RUNNING)
    tracker.reported(
      { divergence: { check: 'event', message: 'later' } },
      RUNNING
    )
    expect(
      tracker.record(
        new Map([[UID, baseline]]),
        new Map([[UID, node(200, 300)]])
      )?.rerunOutcomes?.replayed?.divergence
    ).toEqual(DIVERGENCE)
  })

  it('ignores a divergence reported while the rerun’s own test is not running', () => {
    for (const nodes of [
      new Map<string, TimeWindowNode>(),
      new Map([[UID, node(0, 100)]]),
      new Map([[UID, node(50)]])
    ]) {
      const tracker = new RerunTracker()
      tracker.track(UID, true, node(0, 100), true, true)
      tracker.reported({ divergence: DIVERGENCE }, nodes)
      expect(
        tracker.record(
          new Map([[UID, baseline]]),
          new Map([[UID, node(200, 300)]])
        )?.rerunOutcomes?.replayed
      ).not.toHaveProperty('divergence')
    }
  })
})

describe('withReplayKind', () => {
  it('marks a strict replay, and drops the mark for a loose replay or a live rerun', () => {
    const strict = withReplayKind(baseline, true, true)
    expect(strict).toMatchObject({
      networkReplayed: true,
      networkReplayStrict: true
    })
    expect(withReplayKind(strict!, true, true)).toBeUndefined()
    expect(withReplayKind(strict!, true, false)).not.toHaveProperty(
      'networkReplayStrict'
    )
    expect(withReplayKind(strict!, false, false)).toEqual({
      ...baseline,
      networkReplayed: false
    })
  })
})
