// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { render } from 'lit'
import type {
  CommandLog,
  OrderEvent,
  PreservedAttempt
} from '@wdio/devtools-shared'

import { replaysInOrder } from '@wdio/devtools-shared'

import {
  latestKind,
  renderRerunBar
} from '../src/components/workbench/compare/rerun-controls.js'

const EVENT: OrderEvent = { doc: 1, seq: 1, t: 4, kind: 'timer', made: 0 }
const row = (pageSeq?: CommandLog['pageSeq']): CommandLog => ({
  command: 'click',
  args: [],
  timestamp: 1,
  ...(pageSeq ? { pageSeq } : {})
})

describe('replaysInOrder', () => {
  it('is true once the baseline recorded page events and placed its commands among them', () => {
    expect(
      replaysInOrder({
        orderEvents: [EVENT],
        commands: [row(), row({ doc: 1, seq: 1 })]
      })
    ).toBe(true)
  })

  it('is false without recorded events, or with events but no placed command', () => {
    expect(replaysInOrder({ commands: [row({ doc: 1, seq: 0 })] })).toBe(false)
    expect(replaysInOrder({ orderEvents: [EVENT], commands: [row()] })).toBe(
      false
    )
  })
})

describe('renderRerunBar', () => {
  const baseline = (
    state: 'failed' | 'passed',
    orderEvents?: OrderEvent[]
  ): PreservedAttempt => ({
    testUid: 't1',
    scope: 'test',
    capturedAt: 0,
    window: { start: 0, end: 1 },
    test: { state },
    commands: [],
    consoleLogs: [],
    networkRequests: [],
    mutations: [],
    sources: {},
    ...(orderEvents ? { orderEvents } : {})
  })
  const ORDER: OrderEvent[] = [
    {
      doc: 1,
      seq: 1,
      t: 2,
      kind: 'answer',
      method: 'GET',
      url: 'http://127.0.0.1:4570/settings'
    },
    { doc: 1, seq: 2, t: 3, kind: 'timer', made: 0 },
    {
      doc: 1,
      seq: 3,
      t: 4,
      kind: 'answer',
      method: 'GET',
      url: 'http://127.0.0.1:4570/user'
    },
    { doc: 1, seq: 4, t: 5, kind: 'input', input: 'click' }
  ]
  const orderLine = (attempt: PreservedAttempt) => {
    const host = document.createElement('div')
    render(renderRerunBar(attempt, undefined), host)
    const line = host.querySelector('.rerun-order')
    return (
      line && {
        text: line.textContent?.trim(),
        title: line.getAttribute('title')
      }
    )
  }

  it('says the order the failed run saw, so a replay that kept it still names it', () => {
    expect(orderLine(baseline('failed', ORDER))).toEqual({
      text: "Failed run's page saw: answer /settings › timer › answer /user › click",
      title:
        'answer http://127.0.0.1:4570/settings › timer › answer http://127.0.0.1:4570/user › click'
    })
  })

  it("names a passed baseline's order as the baseline's, and shows none without a recording", () => {
    expect(orderLine(baseline('passed', ORDER))?.text).toBe(
      "Baseline's page saw: answer /settings › timer › answer /user › click"
    )
    expect(orderLine(baseline('failed'))).toBeNull()
  })
})

describe('latestKind', () => {
  it('names a strict replay as such in the pop-out, not as a plain replay', () => {
    expect(latestKind({ replayed: true, strict: true }).label).toBe(
      'Replay strict'
    )
    expect(latestKind({ replayed: true, strict: false }).label).toBe(
      'Replay network'
    )
    expect(latestKind({ replayed: false, strict: false }).label).toBe(
      'Rerun live'
    )
  })
})
