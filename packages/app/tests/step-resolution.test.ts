import { describe, it, expect } from 'vitest'

import { liveWindowFor } from '../src/components/workbench/compare/stepResolution.js'

describe('liveWindowFor', () => {
  it('spans the earliest step start to the latest step end', () => {
    expect(
      liveWindowFor([
        { uid: 'a', start: 200, end: 300 },
        { uid: 'b', start: 100, end: 250 }
      ])
    ).toEqual({ start: 100, end: 300 })
  })

  it('ends a running step now', () => {
    expect(liveWindowFor([{ uid: 'a', start: 100 }], 900)).toEqual({
      start: 100,
      end: 900
    })
  })

  it('is undefined when no step reports a bound', () => {
    expect(liveWindowFor([{ uid: 'a' }])).toBeUndefined()
    expect(liveWindowFor([])).toBeUndefined()
  })

  it('ignores an unbounded step rather than widening the window', () => {
    expect(
      liveWindowFor([{ uid: 'a', start: 100, end: 200 }, { uid: 'b' }], 900)
    ).toEqual({ start: 100, end: 200 })
  })

  it('keeps filtering by the end when no step reports a start', () => {
    expect(liveWindowFor([{ uid: 'a', end: 400 }])).toEqual({
      start: 0,
      end: 400
    })
  })
})
