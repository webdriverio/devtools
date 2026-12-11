import { describe, it, expect } from 'vitest'

import {
  RECORD_ORDER_GLOBAL,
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

describe('orderEventTime', () => {
  it("adds the page-clock time to its document's start", () => {
    expect(orderEventTime({ doc: 1_000, t: 250.5 })).toBe(1_250.5)
  })
})
