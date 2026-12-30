import { describe, expect, it } from 'vitest'

import { failedRuns } from '../src/components/sidebar/failed-runs.js'
import type { TestEntry } from '../src/components/sidebar/types.js'

const entry = (
  uid: string,
  state: string,
  children: TestEntry[] = [],
  extra: Partial<TestEntry> = {}
): TestEntry => ({
  uid,
  state,
  label: uid,
  type: children.length ? 'suite' : 'test',
  children,
  ...extra
})
const uids = (roots: TestEntry[]) =>
  failedRuns(undefined, roots).map((runs) => runs.map(({ uid }) => uid))

describe('failedRuns', () => {
  it('groups by the suite that holds the tests, however deep it is', () => {
    const file = entry('test_shop', 'failed', [
      entry('test_alone', 'failed'),
      entry('TestLogin', 'failed', [
        entry('opens', 'passed'),
        entry('wrong', 'failed'),
        entry('empty', 'failed')
      ]),
      entry('TestMenu', 'failed', [entry('picks', 'failed')]),
      entry('TestFine', 'passed', [entry('works', 'passed')])
    ])
    expect(uids([file])).toEqual([
      ['test_alone'],
      ['wrong', 'empty'],
      ['picks']
    ])
  })

  it('takes a suite as a whole when a hook failed or no test in it did', () => {
    const hooked = entry('Login', 'failed', [
      entry('before all', 'failed', [], { hook: true }),
      entry('opens', 'failed')
    ])
    const silent = entry('Menu', 'failed', [entry('opens', 'skipped')])
    expect(uids([hooked, silent])).toEqual([['Login'], ['Menu']])
  })
})
