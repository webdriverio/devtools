import { describe, expect, it } from 'vitest'

import { STOPPED_ERROR } from '../src/controller/mark-running.js'
import { RetryWatch } from '../src/controller/retry-watch.js'
import type {
  SuiteStatsFragment,
  TestStatsFragment
} from '../src/controller/types.js'

type Given = Partial<TestStatsFragment> & { at?: number }

const test = (
  title: string,
  state: TestStatsFragment['state'],
  { at = 1, ...more }: Given = {}
): TestStatsFragment => ({
  uid: title,
  title,
  fullTitle: title,
  state,
  start: new Date(at),
  ...more
})

/** What the watch marks in a tree that holds these tests now. */
function marked(watch: RetryWatch, ...tests: TestStatsFragment[]): string[] {
  const nested: SuiteStatsFragment = { uid: 'nested', tests }
  watch.mark([{ uid: 'root', suites: [nested] }])
  return tests.filter(({ retried }) => retried).map(({ uid }) => uid)
}

const read = (watch: RetryWatch, before: string, now: string) =>
  watch.sourcesRead({ '/repo/a.js': before }, { '/repo/a.js': now })
const edit = (watch: RetryWatch) => read(watch, 'expect(1)', 'expect(2)')

describe('RetryWatch', () => {
  it('marks a test that failed and passed when it ran again, not one that always passed', () => {
    const watch = new RetryWatch()
    expect(
      marked(watch, test('adds', 'failed'), test('pays', 'passed'))
    ).toEqual([])
    expect(marked(watch, test('adds', 'running', { at: 2 }))).toEqual([])
    expect(
      marked(watch, test('adds', 'passed', { at: 2 }), test('pays', 'passed'))
    ).toEqual(['adds'])
  })

  it('keeps the mark through later reruns, until the test fails again', () => {
    const watch = new RetryWatch()
    marked(watch, test('adds', 'failed'))
    marked(watch, test('adds', 'passed', { at: 2 }))
    expect(marked(watch, test('adds', 'passed', { at: 3 }))).toEqual(['adds'])
    expect(marked(watch, test('adds', 'failed', { at: 4 }))).toEqual([])
    expect(marked(watch, test('adds', 'passed', { at: 5 }))).toEqual(['adds'])
  })

  it('knows a test by its name when the rerun gives it another uid and leaves its suite empty first', () => {
    const watch = new RetryWatch()
    marked(watch, test('adds', 'failed'))
    marked(watch)
    expect(
      marked(watch, test('adds', 'passed', { at: 2, uid: 'other' }))
    ).toEqual(['other'])
  })

  it('leaves out one that an edit may have fixed', () => {
    const watch = new RetryWatch()
    marked(watch, test('adds', 'failed'))
    edit(watch)
    marked(watch, test('adds', 'failed'))
    expect(marked(watch, test('adds', 'passed', { at: 2 }))).toEqual([])
    expect(marked(watch, test('adds', 'passed', { at: 3 }))).toEqual([])
  })

  it('counts one that failed again after the edit', () => {
    const watch = new RetryWatch()
    marked(watch, test('adds', 'failed'))
    edit(watch)
    marked(watch, test('adds', 'failed', { at: 2 }))
    expect(marked(watch, test('adds', 'passed', { at: 3 }))).toEqual(['adds'])
  })

  it('keeps what passed on retry before an edit', () => {
    const watch = new RetryWatch()
    marked(watch, test('adds', 'failed'))
    marked(watch, test('adds', 'passed', { at: 2 }))
    watch.runStarted()
    edit(watch)
    expect(marked(watch, test('adds', 'passed', { at: 3 }))).toEqual(['adds'])
  })

  it.each([
    ["logIn('secret')\nend", "logIn('••••')\nend", true],
    ["logIn('••••')\nend", "logIn('secret')\nend", true],
    ["a('one', 'two', 3)", "a('••••', '••••', 3)", true],
    ["a('one', 'two', 3)", "a('••••', '••••', 4)", false],
    ["a('one', 'two')", "b('••••', 'two')", false],
    ["logIn('••••', 'two')", "logIn('one', '••••')", true],
    ["logIn('••••', 'two')", "logOut('one', '••••')", false],
    ["logIn('••••', 'two')", "logIn('one', '••••', 3)", false],
    ["a('one', 'two', 3)", "a('••••', 'four', '••••', 3)", false],
    ["logIn('secret')", "logIn('secret')\nend", false],
    ["logIn('••••')\nexpect(1)", "logIn('secret')\nexpect(2)", false]
  ])(
    'tells an edit from a password that is hidden: %j, %j',
    (before, now, same) => {
      const watch = new RetryWatch()
      marked(watch, test('adds', 'failed'))
      read(watch, before, now)
      expect(marked(watch, test('adds', 'passed', { at: 2 }))).toEqual(
        same ? ['adds'] : []
      )
    }
  )

  it('leaves out one whose edited source arrives after it passed, in that run only', () => {
    const watch = new RetryWatch()
    marked(watch, test('adds', 'failed'))
    watch.runStarted()
    marked(watch, test('adds', 'passed', { at: 2 }))
    edit(watch)
    expect(marked(watch, test('adds', 'passed', { at: 2 }))).toEqual([])
  })

  it('takes a test that was stopped for no failure', () => {
    const watch = new RetryWatch()
    const error = { name: STOPPED_ERROR, message: 'Test execution stopped' }
    marked(watch, test('adds', 'failed', { error }))
    expect(marked(watch, test('adds', 'passed', { at: 2 }))).toEqual([])
  })

  it('waits for every step that shares a name', () => {
    const watch = new RetryWatch()
    const step = (uid: string, state: TestStatsFragment['state'], at: number) =>
      test('I click', state, { uid, at })
    marked(watch, step('1', 'passed', 1), step('2', 'failed', 1))
    expect(
      marked(watch, step('1', 'passed', 2), step('2', 'running', 2))
    ).toEqual([])
    expect(
      marked(watch, step('1', 'passed', 2), step('2', 'passed', 2))
    ).toEqual(['1', '2'])
  })

  it('tells the examples of an outline apart, whose steps share their names', () => {
    const watch = new RetryWatch()
    const example = (uid: string, state: TestStatsFragment['state']) => ({
      uid,
      tests: [test('I click', state, { uid: `${uid}-step` })]
    })
    const retried = (...suites: SuiteStatsFragment[]) => {
      watch.mark([{ uid: 'root', suites }])
      return suites.filter(({ tests }) => tests?.[0].retried).map((s) => s.uid)
    }
    retried(example('first', 'passed'), example('second', 'failed'))
    expect(
      retried(example('first', 'passed'), example('second', 'passed'))
    ).toEqual(['second'])
  })

  it('starts over with Run all', () => {
    const watch = new RetryWatch()
    marked(watch, test('adds', 'failed'))
    watch.forget()
    expect(marked(watch, test('adds', 'passed', { at: 2 }))).toEqual([])
  })
})
