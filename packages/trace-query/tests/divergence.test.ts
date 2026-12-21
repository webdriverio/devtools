import { describe, expect, it } from 'vitest'
import { MAX_ALIGN_CELLS } from '@wdio/devtools-trace/key-alignment'
import { firstDivergence } from '../src/divergence.js'
import type { ActionNode } from '../src/types.js'

function nodes(selectors: string[]): ActionNode[] {
  return selectors.map((selector, index) => ({
    action: {
      command: { command: 'click', selector, args: [], timestamp: index },
      index,
      callId: `call@${index}`,
      startMs: index,
      endMs: index
    },
    status: 'passed',
    children: []
  }))
}

describe('firstDivergence', () => {
  it('says what follows a divergence is not counted when too much differs to line up', () => {
    const side = Math.sqrt(MAX_ALIGN_CELLS)
    const a = nodes([
      '#s',
      ...Array.from({ length: side + 1 }, (_, i) => `#a${i}`)
    ])
    const b = nodes(['#s', ...Array.from({ length: side }, (_, i) => `#b${i}`)])
    const { aligned, divergence } = firstDivergence(a, b)
    expect(aligned).toBe(1)
    expect(divergence?.a?.action.callId).toBe('call@1')
    expect(divergence?.b?.action.callId).toBe('call@1')
    expect(divergence?.rest).toBeUndefined()
  })
})
