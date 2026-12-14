import { describe, expect, it } from 'vitest'

import { finishedOutcome } from '../src/baseline/rerun-outcome.js'
import type { TimeWindowNode } from '../src/baseline/types.js'

const node = (over: Partial<TimeWindowNode>): TimeWindowNode => ({
  uid: 't1',
  kind: 'test',
  start: 100,
  end: 200,
  childUids: [],
  ...over
})

describe('finishedOutcome', () => {
  it("keeps a failed rerun's message, so Compare can tell a failure on other data", () => {
    expect(
      finishedOutcome(
        node({ error: { message: 'Received: "erik"' } }),
        'failed',
        undefined
      )
    ).toEqual({
      status: 'failed',
      finishedAt: 200,
      message: 'Received: "erik"'
    })
  })

  it('keeps no message for a pass, and cuts a long one', () => {
    expect(
      finishedOutcome(node({ error: { message: 'x' } }), 'passed', undefined)
    ).toEqual({ status: 'passed', finishedAt: 200 })
    const long = finishedOutcome(
      node({ error: { message: 'y'.repeat(5000) } }),
      'failed',
      undefined
    )
    expect(long?.message).toHaveLength(2000)
  })
})
