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
    expect(changes.get(a)).toEqual([{ other: 'GET /b', firstInBaseline: true }])
    expect(changes.get(b)).toEqual([
      { other: 'GET /a', firstInBaseline: false }
    ])
    expect(changes.has(c)).toBe(false)
  })

  it('keeps a call to another site when it holds the failure value', () => {
    const own = comparison('GET /a', 10, 30)
    const offSite = {
      ...comparison('GET /b', 20, 10),
      thirdParty: true,
      carriesFailureValue: true
    }
    expect(answerOrderChanges([own, offSite]).get(own)).toEqual([
      { other: 'GET /b', firstInBaseline: true }
    ])
  })
})

describe('answerOrderTitle', () => {
  it('says which request it swapped places with, in which run', () => {
    expect(
      answerOrderTitle([
        { other: 'GET /user', firstInBaseline: true },
        { other: 'GET /poll (call 2)', firstInBaseline: false }
      ])
    ).toBe(
      'Answered before GET /user in the baseline, after it in the latest run; Answered after GET /poll (call 2) in the baseline, before it in the latest run'
    )
  })

  it('names three requests, counts the rest and says when the latest run was replayed', () => {
    const changes = ['/a', '/b', '/c', '/d', '/e'].map((path) => ({
      other: `GET ${path}`,
      firstInBaseline: true
    }))
    const title = answerOrderTitle(changes, true)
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
