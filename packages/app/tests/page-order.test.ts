import { describe, it, expect } from 'vitest'
import type { OrderEvent } from '@wdio/devtools-shared'

import { describePageOrder } from '../src/components/workbench/compare/page-order.js'

const event = (seq: number, partial: Partial<OrderEvent>): OrderEvent => ({
  doc: 1,
  seq,
  t: seq * 10,
  kind: 'timer',
  ...partial
})
const answer = (seq: number, path: string, call?: number) =>
  event(seq, {
    kind: 'answer',
    method: 'GET',
    url: `http://127.0.0.1:4570${path}`,
    ...(call === undefined ? {} : { call })
  })

describe('describePageOrder', () => {
  it('names answers by path, timers and input, leaving out animation frames', () => {
    expect(
      describePageOrder([
        answer(1, '/settings'),
        event(2, { kind: 'frame' }),
        event(3, { kind: 'timer', made: 0 }),
        answer(4, '/user'),
        event(5, { kind: 'input', input: 'click' })
      ])
    ).toBe('answer /settings › timer › answer /user › click')
  })

  it('says which call to a repeated URL, a failed answer, an interval and a new page', () => {
    expect(
      describePageOrder([
        answer(1, '/user?id=1', 1),
        event(2, {
          kind: 'answer-failed',
          method: 'GET',
          url: 'http://127.0.0.1:4570/settings'
        }),
        event(3, { kind: 'timer', repeat: true }),
        { ...answer(1, '/next'), doc: 2 }
      ])
    ).toBe(
      'answer /user (call 2) › failed /settings › interval › new page › answer /next'
    )
  })

  it('names the first eight events and counts the rest', () => {
    const events = Array.from({ length: 11 }, (_, i) =>
      answer(i + 1, `/r${i + 1}`)
    )
    expect(describePageOrder(events)).toBe(
      'answer /r1 › answer /r2 › answer /r3 › answer /r4 › answer /r5 › answer /r6 › answer /r7 › answer /r8 › +3 more'
    )
  })

  it('shortens a long path to its start and end, and names every event by its whole URL in full', () => {
    const long = `/api/v1/${'segment/'.repeat(8)}user`
    const events = [
      answer(1, `${long}?token=abc`),
      ...Array.from({ length: 9 }, (_, i) => answer(i + 2, `/r${i}`))
    ]
    const short = describePageOrder(events)!
    expect(short.startsWith('answer /api/v1/segment/se…')).toBe(true)
    expect(short.split(' › ')[0].length).toBeLessThanOrEqual(
      'answer '.length + 40
    )
    expect(short.endsWith('+2 more')).toBe(true)
    const full = describePageOrder(events, true)!
    expect(
      full.startsWith(`answer http://127.0.0.1:4570${long}?token=abc`)
    ).toBe(true)
    expect(full.split(' › ')).toHaveLength(10)
  })

  it('is undefined without events, or with animation frames only', () => {
    expect(describePageOrder(undefined)).toBeUndefined()
    expect(describePageOrder([event(1, { kind: 'frame' })])).toBeUndefined()
  })
})
