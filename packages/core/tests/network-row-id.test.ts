import { describe, expect, it } from 'vitest'
import { networkRowId } from '../src/network-row-id.js'

describe('networkRowId', () => {
  it('names the first hop by the request id alone', () => {
    expect(networkRowId('R1', undefined)).toBe('R1')
    expect(networkRowId('R1', 0)).toBe('R1')
  })

  it('appends the hop for each redirect after it', () => {
    expect(networkRowId('R1', 1)).toBe('R1#1')
    expect(networkRowId('R1', 3)).toBe('R1#3')
  })

  it('reads a count that is not a positive integer as the first hop', () => {
    for (const count of [-1, 1.5, '2', true, Number.NaN, null]) {
      expect(networkRowId('R1', count)).toBe('R1')
    }
  })
})
