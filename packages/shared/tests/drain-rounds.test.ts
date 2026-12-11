import { describe, it, expect } from 'vitest'
import { heldTraceItems, mergeDrainPayloads } from '../src/collector.js'

describe('heldTraceItems', () => {
  it('reads a positive whole count', () => {
    expect(heldTraceItems({ pendingTraceData: 2 })).toBe(2)
  })

  it.each([
    [null],
    [{}],
    [{ pendingTraceData: 0 }],
    [{ pendingTraceData: -1 }],
    [{ pendingTraceData: 1.5 }],
    [{ pendingTraceData: '3' }]
  ])('reads %j as nothing held', (payload) => {
    expect(heldTraceItems(payload)).toBe(0)
  })
})

describe('mergeDrainPayloads', () => {
  it('joins lists in order and takes other fields from the later reply', () => {
    expect(
      mergeDrainPayloads(
        { mutations: [1], metadata: { url: 'a' }, pendingTraceData: 1 },
        { mutations: [2], metadata: { url: 'b' }, pendingTraceData: 0 }
      )
    ).toEqual({
      mutations: [1, 2],
      metadata: { url: 'b' },
      pendingTraceData: 0
    })
  })
})
