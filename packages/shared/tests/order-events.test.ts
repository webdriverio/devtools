import { describe, it, expect } from 'vitest'

import {
  RECORD_ORDER_GLOBAL,
  isOrderEvent,
  isPageSeq,
  orderEventTime,
  orderRecordingPrelude
} from '../src/order-events.js'

describe('orderRecordingPrelude', () => {
  it('declares the global the page recorder reads', () => {
    expect(orderRecordingPrelude()).toBe(`var ${RECORD_ORDER_GLOBAL} = true;\n`)
  })
})

describe('isPageSeq', () => {
  it('accepts a document and a sequence number, and nothing else', () => {
    expect(isPageSeq({ doc: 1_796_000_000_000, seq: 0 })).toBe(true)
    expect(isPageSeq({ doc: 1, seq: 3 })).toBe(true)
    expect(isPageSeq(null)).toBe(false)
    expect(isPageSeq(true)).toBe(false)
    expect(isPageSeq({ doc: 1 })).toBe(false)
    expect(isPageSeq({ doc: 1, seq: -1 })).toBe(false)
    expect(isPageSeq({ doc: 1, seq: 1.5 })).toBe(false)
    expect(isPageSeq({ doc: Number.NaN, seq: 1 })).toBe(false)
  })
})

describe('isOrderEvent', () => {
  it('accepts an event with a document, sequence number, time and known kind', () => {
    expect(isOrderEvent({ doc: 1, seq: 1, t: 2.5, kind: 'timer' })).toBe(true)
    expect(
      isOrderEvent({ doc: 1, seq: 2, t: 3, kind: 'answer', url: '/u', call: 0 })
    ).toBe(true)
  })

  it('refuses anything else', () => {
    expect(isOrderEvent(null)).toBe(false)
    expect(isOrderEvent('timer')).toBe(false)
    expect(isOrderEvent({ doc: 1, seq: 1, t: 2, kind: 'message' })).toBe(false)
    expect(isOrderEvent({ doc: 1, seq: 1.5, t: 2, kind: 'timer' })).toBe(false)
    expect(isOrderEvent({ doc: 1, seq: 1, kind: 'timer' })).toBe(false)
    expect(isOrderEvent({ seq: 1, t: 2, kind: 'timer' })).toBe(false)
    expect(isOrderEvent({ doc: 1, seq: 0, t: 2, kind: 'timer' })).toBe(false)
    expect(
      isOrderEvent({ doc: 1, seq: 1, t: 2, kind: 'answer', url: { x: 1 } })
    ).toBe(false)
    expect(
      isOrderEvent({ doc: 1, seq: 1, t: 2, kind: 'timer', repeat: 'yes' })
    ).toBe(false)
  })
})

describe('orderEventTime', () => {
  it("adds the page-clock time to its document's start", () => {
    expect(orderEventTime({ doc: 1_000, t: 250.5 })).toBe(1_250.5)
  })
})
