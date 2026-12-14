import { describe, it, expect } from 'vitest'
import type { PreservedAttempt, ReplayReport } from '@wdio/devtools-shared'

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
const REPORT: ReplayReport = {
  served: 2,
  unserved: [],
  ordered: {
    released: 4,
    skipped: [],
    unreached: [],
    checked: true,
    divergence: {
      check: 'dom',
      message: 'The page after answer GET /user differs from the recording'
    }
  }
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
const ENDED = new Map([[UID, node(200, 300)]])

function tracked(replayed = true) {
  const tracker = new RerunTracker()
  tracker.track(UID, replayed, node(0, 100), true)
  return tracker
}

const recorded = (tracker: RerunTracker) =>
  tracker.record(new Map([[UID, baseline]]), ENDED)?.rerunOutcomes?.replayed

describe("RerunTracker with a replay's report", () => {
  it('records the report a replay sent while its test ran with its outcome', () => {
    const tracker = tracked()
    expect(tracker.reported(REPORT, RUNNING)).toBe(false)
    expect(recorded(tracker)).toEqual({
      status: 'passed',
      finishedAt: 300,
      report: REPORT
    })
  })

  it("asks for the outcome to be recorded again when the report lands after the test's end", () => {
    const tracker = tracked()
    expect(recorded(tracker)).toEqual({ status: 'passed', finishedAt: 300 })
    expect(tracker.reported(REPORT, ENDED)).toBe(true)
    expect(recorded(tracker)?.report).toEqual(REPORT)
  })

  it('records no report when none came', () => {
    expect(recorded(tracked())).toEqual({ status: 'passed', finishedAt: 300 })
  })

  it('ignores a report for a live rerun, and a message that is not a report', () => {
    const live = tracked(false)
    expect(live.reported(REPORT, RUNNING)).toBe(false)
    const replay = tracked()
    expect(replay.reported({ served: 'all' }, RUNNING)).toBe(false)
    expect(recorded(replay)).not.toHaveProperty('report')
  })

  it("ignores a report from before the rerun's own attempt", () => {
    for (const nodes of [
      new Map<string, TimeWindowNode>(),
      new Map([[UID, node(0, 100)]]),
      new Map([[UID, node(50)]])
    ]) {
      const tracker = tracked()
      expect(tracker.reported(REPORT, nodes)).toBe(false)
      expect(recorded(tracker)).not.toHaveProperty('report')
    }
  })
})

describe('withReplayKind', () => {
  it('marks the kind of rerun launched, and nothing when it is marked so already', () => {
    const replayed = withReplayKind(baseline, true)
    expect(replayed).toEqual({ ...baseline, networkReplayed: true })
    expect(withReplayKind(replayed!, true)).toBeUndefined()
    expect(withReplayKind(replayed!, false)).toEqual({
      ...baseline,
      networkReplayed: false
    })
  })
})
