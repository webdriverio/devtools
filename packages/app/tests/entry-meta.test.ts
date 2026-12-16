import { describe, it, expect } from 'vitest'
import type { CommandLog } from '@wdio/devtools-shared'

import { entryMeta } from '../src/components/sidebar/entry-meta.js'
import type { ActionScope } from '../src/components/sidebar/entry-actions.js'
import type { TestEntry } from '../src/components/sidebar/types.js'

const entry = (extra: Partial<TestEntry> = {}): TestEntry => ({
  uid: 'u',
  label: 'u',
  type: 'test',
  children: [],
  ...extra
})

const scope = (count: number): ActionScope => ({
  commands: Array.from({ length: count }, (_, i): CommandLog => ({
    command: 'c',
    args: [],
    timestamp: i
  })),
  mutations: [],
  gapOf: new Map(),
  timeline: []
})

describe('entryMeta', () => {
  it("names a test's actions and how long it ran", () => {
    expect(entryMeta(entry({ start: 1000, end: 2200 }), scope(5))).toBe(
      '5 · 1.20s'
    )
  })

  it('counts the actions listed before and after its children together', () => {
    expect(entryMeta(entry(), scope(2), scope(1))).toBe('3')
  })

  it('leaves out what a running test cannot say yet', () => {
    expect(entryMeta(entry({ start: 1000 }))).toBe('')
  })

  it('says nothing for a suite, whose tally would change with every result', () => {
    const suite = entry({
      type: 'suite',
      children: [entry({ state: 'passed' }), entry({ state: 'failed' })]
    })
    expect(entryMeta(suite, scope(3))).toBe('')
  })
})

describe('entryMeta for a test that never ran', () => {
  it('names no time for a skipped test, which reports an end equal to its start', () => {
    expect(entryMeta(entry({ state: 'skipped', start: 5, end: 5 }))).toBe('')
  })
})
