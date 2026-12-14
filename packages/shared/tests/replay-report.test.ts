import { describe, it, expect } from 'vitest'

import {
  isReplayReport,
  replayFollowed,
  type ReplayReport
} from '../src/replay-report.js'

const FOLLOWED: ReplayReport = {
  served: 2,
  unserved: [],
  ordered: { released: 4, skipped: [], checked: true }
}

describe('replayFollowed', () => {
  it('follows only with every call served, every event released, no difference and nothing blocked', () => {
    expect(replayFollowed(FOLLOWED)).toBe(true)
    expect(replayFollowed({ served: 3, unserved: [] })).toBe(true)
    expect(replayFollowed({ ...FOLLOWED, unserved: ['GET /user'] })).toBe(false)
    expect(replayFollowed({ ...FOLLOWED, blocked: ['GET /ads'] })).toBe(false)
    expect(
      replayFollowed({
        ...FOLLOWED,
        ordered: { ...FOLLOWED.ordered!, skipped: ['timer 0'] }
      })
    ).toBe(false)
    expect(
      replayFollowed({
        ...FOLLOWED,
        ordered: {
          ...FOLLOWED.ordered!,
          divergence: { check: 'dom', message: 'differs' }
        }
      })
    ).toBe(false)
  })
})

describe('isReplayReport', () => {
  it('accepts a report a worker sends, and rejects anything else', () => {
    expect(isReplayReport(FOLLOWED)).toBe(true)
    expect(isReplayReport({ served: 0, unserved: [], blocked: [] })).toBe(true)
    expect(isReplayReport({ served: '2', unserved: [] })).toBe(false)
    expect(isReplayReport({ served: 2, unserved: [1] })).toBe(false)
    expect(
      isReplayReport({ ...FOLLOWED, ordered: { released: 1, skipped: [] } })
    ).toBe(false)
    expect(
      isReplayReport({
        ...FOLLOWED,
        ordered: {
          ...FOLLOWED.ordered!,
          divergence: { check: 'colour', message: 'x' }
        }
      })
    ).toBe(false)
    expect(isReplayReport(null)).toBe(false)
  })
})
