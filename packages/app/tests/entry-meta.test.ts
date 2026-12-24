import { describe, it, expect } from 'vitest'

import { entryMeta, runProgress } from '../src/components/sidebar/entry-meta.js'
import type { TestEntry } from '../src/components/sidebar/types.js'

const entry = (extra: Partial<TestEntry> = {}): TestEntry => ({
  uid: 'u',
  label: 'u',
  type: 'test',
  children: [],
  ...extra
})

describe('entryMeta', () => {
  it('names how long a test ran', () => {
    expect(entryMeta(entry({ start: 1000, end: 2200 }))).toBe('1.20s')
  })

  it('leaves out what a running test cannot say yet', () => {
    expect(entryMeta(entry({ start: 1000 }))).toBe('')
  })

  it('says nothing for a suite, whose tally would change with every result', () => {
    const suite = entry({
      type: 'suite',
      children: [entry({ state: 'passed' }), entry({ state: 'failed' })]
    })
    expect(entryMeta(suite)).toBe('')
  })
})

describe('entryMeta for a test that never ran', () => {
  it('names no time for a skipped test, which reports an end equal to its start', () => {
    expect(entryMeta(entry({ state: 'skipped', start: 5, end: 5 }))).toBe('')
  })
})

describe('runProgress', () => {
  const child = (state: string, children: TestEntry[] = []) =>
    ({ uid: state, state, children }) as unknown as TestEntry

  it('counts the finished tests below a running suite, however deep', () => {
    const suite = child('running', [
      child('passed'),
      child('running', [child('failed'), child('running'), child('pending')])
    ])
    expect(runProgress(suite)).toBe(0.5)
  })

  it('has no share while only the test that runs is left, as on a first run', () => {
    expect(
      runProgress(child('running', [child('passed'), child('running')]))
    ).toBeUndefined()
  })

  it('has no share for a single test or a suite that is not running', () => {
    expect(runProgress(child('running'))).toBeUndefined()
    expect(runProgress(child('passed', [child('passed')]))).toBeUndefined()
  })
})
