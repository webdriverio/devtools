import { describe, it, expect } from 'vitest'
import type { CommandLog, OrderEvent } from '@wdio/devtools-shared'

import { replaysInOrder } from '@wdio/devtools-shared'

import { latestKind } from '../src/components/workbench/compare/rerun-controls.js'

const EVENT: OrderEvent = { doc: 1, seq: 1, t: 4, kind: 'timer', made: 0 }
const row = (pageSeq?: CommandLog['pageSeq']): CommandLog => ({
  command: 'click',
  args: [],
  timestamp: 1,
  ...(pageSeq ? { pageSeq } : {})
})

describe('replaysInOrder', () => {
  it('is true once the baseline recorded page events and placed its commands among them', () => {
    expect(
      replaysInOrder({
        orderEvents: [EVENT],
        commands: [row(), row({ doc: 1, seq: 1 })]
      })
    ).toBe(true)
  })

  it('is false without recorded events, or with events but no placed command', () => {
    expect(replaysInOrder({ commands: [row({ doc: 1, seq: 0 })] })).toBe(false)
    expect(replaysInOrder({ orderEvents: [EVENT], commands: [row()] })).toBe(
      false
    )
  })
})

describe('latestKind', () => {
  it('names a strict replay as such in the pop-out, not as a plain replay', () => {
    expect(latestKind({ replayed: true, strict: true }).label).toBe(
      'Replay strict'
    )
    expect(latestKind({ replayed: true, strict: false }).label).toBe(
      'Replay network'
    )
    expect(latestKind({ replayed: false, strict: false }).label).toBe(
      'Rerun live'
    )
  })
})
