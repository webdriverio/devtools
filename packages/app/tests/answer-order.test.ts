import { describe, it, expect } from 'vitest'

import {
  answerOrderChanges,
  answerOrderTitle,
  answerRanks,
  ordinal
} from '../src/components/workbench/compare/answer-order.js'
import type { NetworkComparison } from '../src/components/workbench/compare/types.js'

const side = (end: number) => ({
  request: {
    id: String(end),
    url: 'http://127.0.0.1/x',
    method: 'GET',
    type: 'fetch' as const,
    status: 200,
    timestamp: 1_000,
    startTime: 0,
    endTime: end
  },
  finishedBefore: 0
})
const comparison = (
  key: string,
  baselineEnd: number,
  latestEnd: number
): NetworkComparison => ({
  key,
  occurrence: 0,
  baseline: side(baselineEnd),
  latest: side(latestEnd),
  differences: [],
  thirdParty: false,
  carriesFailureValue: false
})

describe('answerOrderChanges', () => {
  it('lists, for each call, the calls it swapped places with', () => {
    const a = comparison('GET /a', 10, 30)
    const b = comparison('GET /b', 20, 10)
    const c = comparison('GET /c', 40, 40)
    const changes = answerOrderChanges([a, b, c])
    expect(changes.get(a)).toEqual({
      examples: [{ other: 'GET /b', firstInBaseline: true }],
      total: 1
    })
    expect(changes.get(b)).toEqual({
      examples: [{ other: 'GET /a', firstInBaseline: false }],
      total: 1
    })
    expect(changes.has(c)).toBe(false)
  })

  it('keeps a call to another site when it holds the failure value', () => {
    const own = comparison('GET /a', 10, 30)
    const offSite = {
      ...comparison('GET /b', 20, 10),
      thirdParty: true,
      carriesFailureValue: true
    }
    expect(answerOrderChanges([own, offSite]).get(own)).toEqual({
      examples: [{ other: 'GET /b', firstInBaseline: true }],
      total: 1
    })
  })
})

describe('answerOrderTitle', () => {
  it('says which request it swapped places with, in which run', () => {
    expect(
      answerOrderTitle({
        examples: [
          { other: 'GET /user', firstInBaseline: true },
          { other: 'GET /poll (call 2)', firstInBaseline: false }
        ],
        total: 2
      })
    ).toBe(
      'Answered before GET /user in the baseline, after it in the latest run; Answered after GET /poll (call 2) in the baseline, before it in the latest run'
    )
  })

  it('names three requests, counts the rest and says when the latest run was replayed', () => {
    const examples = ['/a', '/b', '/c'].map((path) => ({
      other: `GET ${path}`,
      firstInBaseline: true
    }))
    const title = answerOrderTitle({ examples, total: 5 }, true)
    expect(title).toContain('GET /c in the baseline')
    expect(title).not.toContain('GET /d')
    expect(title).toContain('and 2 more')
    expect(title).toContain(
      'The latest run was replayed: it was answered in the order the page asked'
    )
  })
})

describe('answerRanks', () => {
  it("gives each call its place among its run's answers", () => {
    const a = comparison('GET /a', 10, 30)
    const b = comparison('GET /b', 20, 10)
    const ranks = answerRanks([a, b])
    expect(ranks.get(a)).toEqual({ baseline: 1, latest: 2 })
    expect(ranks.get(b)).toEqual({ baseline: 2, latest: 1 })
  })
})

describe('ordinal', () => {
  it('words a place', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '101st'
    ])
  })
})

describe('answerOrderChanges: what it keeps', () => {
  it('names the first three flips of a call and counts the rest', () => {
    const own = comparison('GET /own', 10, 100)
    const others = ['/a', '/b', '/c', '/d', '/e'].map((path, i) =>
      comparison(`GET ${path}`, 20 + i, 50 + i)
    )
    const flips = answerOrderChanges([own, ...others]).get(own)
    expect(flips?.examples).toHaveLength(3)
    expect(flips?.total).toBe(5)
  })

  it('does not count as answered a call with no response status, as Resource Timing leaves an aborted one', () => {
    const a = comparison('GET /a', 10, 30)
    const aborted = comparison('GET /b', 20, 10)
    const noStatus = (s: NonNullable<NetworkComparison['baseline']>) => ({
      ...s,
      request: { ...s.request, status: undefined }
    })
    aborted.baseline = noStatus(aborted.baseline!)
    expect(answerOrderChanges([a, aborted]).size).toBe(0)
  })
})
