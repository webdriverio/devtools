import { describe, expect, it } from 'vitest'
import { foldedStartTime } from '../src/folded-start.js'

describe('foldedStartTime', () => {
  it('keeps the first poll start when a later poll replaces the row', () => {
    expect(foldedStartTime(1000, 9000)).toBe(1000)
  })

  it('takes the earlier start whichever row knew it', () => {
    expect(foldedStartTime(9000, 1000)).toBe(1000)
  })

  it('uses whichever start is known', () => {
    expect(foldedStartTime(undefined, 9000)).toBe(9000)
    expect(foldedStartTime(1000, undefined)).toBe(1000)
    expect(foldedStartTime(undefined, undefined)).toBeUndefined()
  })
})
