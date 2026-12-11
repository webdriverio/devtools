import { afterAll, describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SuiteStats, TestStats } from '@wdio/reporter'
import { deterministicUid } from '@wdio/devtools-core'
import { TestReporter } from '../src/reporter.js'
import { hookTestUid } from '../src/test-metadata.js'

// A real spec on disk: the reporter keys a row on the file its source lookup finds the test in.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-test-uid-'))
const FILE = path.join(DIR, 'login.e2e.ts')
fs.writeFileSync(
  FILE,
  [
    "describe('Login', () => {",
    "  it('logs in with a valid password', () => {})",
    "  describe('with a bad password', () => {",
    "    it('shows an error', () => {})",
    '  })',
    '})',
    "describe('Checkout', () => {",
    "  it('pays by card', () => {})",
    '})'
  ].join('\n')
)

afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }))

// Mocha's shape: own title, parent and file, with fullTitle() on the prototype.
class Runnable {
  constructor(
    public title: string,
    public parent?: Runnable,
    public file?: string
  ) {}

  fullTitle(): string {
    const parent = this.parent?.fullTitle()
    return parent ? `${parent} ${this.title}` : this.title
  }
}

function mochaTest(suites: string[], title: string) {
  let parent = new Runnable('')
  for (const suite of suites) {
    parent = new Runnable(suite, parent, FILE)
  }
  return new Runnable(title, parent, FILE)
}

// What @wdio/mocha-framework passes a test hook: a spread copy, then mocha's context.
function hookArgs(test: Runnable) {
  return [{ ...test, parent: test.parent?.title }, { test }] as const
}

function reporterRowUid(suites: string[], title: string) {
  const reporter = new TestReporter(
    { logFile: path.join(os.tmpdir(), 'hook-test-uid-reporter.log') },
    () => {},
    () => {}
  )
  const emit = (event: string, payload: Record<string, unknown>) =>
    reporter.emit(event, { cid: '0-0', specs: [FILE], ...payload })
  emit('runner:start', { capabilities: { browserName: 'chrome' }, config: {} })
  suites.forEach((suite, i) =>
    emit('suite:start', {
      uid: `suite-${i}`,
      title: suite,
      type: 'suite',
      file: FILE,
      fullTitle: suites.slice(0, i + 1).join('.')
    })
  )
  emit('test:start', {
    type: 'test',
    uid: 'test-0',
    title,
    fullTitle: [...suites, title].join('.'),
    parent: suites.at(-1),
    file: FILE
  })
  const innermost = reporter.suites[`suite-${suites.length - 1}`] as SuiteStats
  return (innermost.tests as TestStats[])[0]!.uid
}

describe('hookTestUid', () => {
  it('matches the reporter row of a test in one describe', () => {
    const [arg, context] = hookArgs(
      mochaTest(['Login'], 'logs in with a valid password')
    )
    expect(hookTestUid(arg, context)).toBe(
      reporterRowUid(['Login'], 'logs in with a valid password')
    )
  })

  it('matches the reporter row of a test in nested describes', () => {
    const [arg, context] = hookArgs(
      mochaTest(['Login', 'with a bad password'], 'shows an error')
    )
    expect(hookTestUid(arg, context)).toBe(
      reporterRowUid(['Login', 'with a bad password'], 'shows an error')
    )
  })

  // parallelMode builds the context itself: no file on the test, one parent level.
  it('matches the reporter row of a test run in mocha parallelMode', () => {
    const test = { title: 'pays by card', parent: { title: 'Checkout' } }
    const context = { test, _runnable: { title: test.title, file: FILE } }
    const arg = { ...test, parent: 'Checkout' }
    expect(hookTestUid(arg, context)).toBe(
      reporterRowUid(['Checkout'], 'pays by card')
    )
  })

  it('stops at the root suite for a test outside any describe', () => {
    const [arg, context] = hookArgs(mochaTest([], 'runs at the top level'))
    expect(hookTestUid(arg, context)).toBe(
      deterministicUid(FILE, 'runs at the top level')
    )
  })

  it('prefers the full title of a test argument when the context has no mocha test', () => {
    expect(
      hookTestUid({ file: FILE, title: 'test', fullTitle: 'Suite test' }, {})
    ).toBe(deterministicUid(FILE, 'Suite test'))
    expect(hookTestUid({ file: FILE }, undefined)).toBeUndefined()
  })
})
