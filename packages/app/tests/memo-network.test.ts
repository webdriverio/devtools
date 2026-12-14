import { describe, it, expect } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'

import { memoizedCompareNetwork } from '../src/components/workbench/compare/memo-network.js'

const row: NetworkRequest = {
  id: 'r1',
  url: 'http://127.0.0.1/user',
  method: 'GET',
  type: 'fetch',
  status: 200,
  timestamp: 1_000,
  startTime: 0,
  endTime: 10
}

describe('memoizedCompareNetwork', () => {
  it('hands back the last result while the runs hold the same rows, rebuilt lists included', () => {
    const compare = memoizedCompareNetwork()
    const first = compare(
      { commands: [], requests: [row] },
      { commands: [], requests: [row] }
    )
    const again = compare(
      { commands: [], requests: [row] },
      { commands: [], requests: [row] }
    )
    expect(again).toBe(first)
  })

  it('compares again when a run gains a row or the failure value changes', () => {
    const compare = memoizedCompareNetwork()
    const first = compare(
      { commands: [], requests: [row] },
      { commands: [], requests: [row] }
    )
    const grown = compare(
      { commands: [], requests: [row] },
      { commands: [], requests: [row, { ...row, id: 'r2' }] }
    )
    expect(grown).not.toBe(first)
    expect(
      compare(
        { commands: [], requests: [row] },
        { commands: [], requests: [row, { ...row, id: 'r2' }] },
        'Ada'
      )
    ).not.toBe(grown)
  })

  it('compares again when the latest run turns out to be a data-only replay', () => {
    const compare = memoizedCompareNetwork()
    const runs = [
      { commands: [], requests: [row] },
      { commands: [], requests: [row] }
    ] as const
    const live = compare(...runs)
    expect(compare(...runs, undefined, true)).not.toBe(live)
  })
})
