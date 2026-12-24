import { BrowserProxy } from '../src/helpers/browserProxy.js'
import type { SessionCapturer } from '../src/session.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SuiteManager } from '../src/helpers/suiteManager.js'
import { TestManager } from '../src/helpers/testManager.js'
import { extractTestMetadata } from '../src/helpers/utils.js'
import {
  finalizeAllSuites,
  type RunLifecycleCtx
} from '../src/run-lifecycle.js'
import { TestReporter } from '../src/reporter.js'
import {
  adoptTest,
  closeOutTestcases,
  pickCurrentTestName,
  startNextTest,
  type TestLifecycleCtx
} from '../src/test-lifecycle.js'
import type { NightwatchBrowser, SuiteStats, TestStats } from '../src/types.js'

const SPEC = [
  "describe('users', () => {",
  '  it(`signs in as ${name}`, run)',
  "  it('opens the page', run)",
  '  it(`${role} opens the page`, run)',
  '})'
].join('\n')

let dir: string
let suite: SuiteStats
let ctx: TestLifecycleCtx
let current: TestStats | null
let rerunLabel: string | undefined

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-unnamed-'))
  const file = path.join(dir, 'users.js')
  fs.writeFileSync(file, SPEC)
  const testReporter = new TestReporter(
    () => {},
    () => undefined
  )
  const suiteManager = new SuiteManager(testReporter)
  current = null
  rerunLabel = undefined
  ctx = {
    testReporter,
    suiteManager,
    testManager: new TestManager(
      testReporter,
      undefined,
      () => 0,
      (of, title) => adoptTest(ctx, of, title)
    ),
    getCurrentTest: () => current,
    setCurrentTest: (test: TestStats) => {
      current = test
    },
    recordAttempt: () => 0,
    getRerunLabel: () => rerunLabel,
    incrementCount: () => {},
    testIcon: () => ''
  } as unknown as TestLifecycleCtx
  const { testNames, testLines } = extractTestMetadata(file)
  suite = suiteManager.getOrCreateSuite(
    'users',
    'users',
    file,
    testNames,
    1,
    testLines
  )
})

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const run = (name: string) =>
  ctx.testManager.startTestIfPending(
    ctx.testManager.detectTestBoundary({ name, module: 'users' })
  )
const PASSED = { passed: 1, failed: 0, errors: 0, skipped: 0, time: '1' }
const FAILED = {
  ...PASSED,
  passed: 0,
  errors: 1,
  lastError: new Error('no such user')
}
const close = (testcases: Record<string, unknown>, steps: string[] = []) =>
  closeOutTestcases(ctx, {
    currentTest: { module: 'users', results: { testcases, steps } }
  } as unknown as NightwatchBrowser)
const outcomes = (testcases: Record<string, unknown> = {}) => {
  finalizeAllSuites(
    ctx as unknown as RunLifecycleCtx,
    { currentTest: { results: { testcases } } } as unknown as NightwatchBrowser
  )
  return suite.tests.map((t) => [
    (t as TestStats).title,
    (t as TestStats).state
  ])
}
const listed = () =>
  suite.tests.map((t) => {
    const { title, state, callSource, order } = t as TestStats
    expect(callSource).toBe(`${suite.file}:${order}`)
    return [title, state, order]
  })

describe('a test whose title the spec does not spell out', () => {
  it('starts no other test in its place', () => {
    expect(
      pickCurrentTestName({ name: '' }, ['opens the page'], new Set(), true)
    ).toBeUndefined()
    expect(
      pickCurrentTestName({ name: '' }, ['opens the page'], new Set())
    ).toBe('opens the page')
  })

  it('is listed under its own name from its first command, in the order run', () => {
    run('signs in as tom')
    expect(current?.title).toBe('signs in as tom')
    run('signs in as ann')
    run('signs in as ann')
    expect(listed()).toEqual([
      ['signs in as tom', 'running', 2],
      ['signs in as ann', 'running', 2],
      ['opens the page', 'pending', 3]
    ])
    expect(current?.title).toBe('signs in as tom')
  })

  // Regression: only a command listed it, so the checks of a test that runs nothing else were given to another test.
  it('keeps the checks it makes when it runs no command', () => {
    const browser = {
      assert: { equal: () => {} },
      currentTest: { name: 'signs in as tom', module: 'users' }
    }
    const proxy = new BrowserProxy(
      { commandsLog: [] } as unknown as SessionCapturer,
      ctx.testManager,
      () => current
    )
    proxy.wrapBrowserCommands(browser as unknown as NightwatchBrowser)
    ;(browser.assert.equal as (...args: unknown[]) => void)(1, 1)
    browser.currentTest.name = 'signs in as ann'
    const uid = proxy.assertionTestUid()

    const [tom, ann] = suite.tests as TestStats[]
    expect([tom.title, ann.title]).toEqual([
      'signs in as tom',
      'signs in as ann'
    ])
    expect(proxy.drainNativeAssertCalls()[0].entry?.testUid).toBe(tom.uid)
    expect(uid).toBe(ann.uid)
  })

  it('is listed with its outcome when it ran no command at all', () => {
    close({ 'signs in as tom': FAILED })
    const [test] = suite.tests as TestStats[]
    expect(test).toMatchObject({
      title: 'signs in as tom',
      state: 'failed',
      error: { message: 'no such user' }
    })
  })

  // Regression: it was taken for the test whose title ends its own, and its failure was gone.
  it('is no other test whose title its own ends with', () => {
    run('opens the page')
    run('admin opens the page')
    close({ 'opens the page': PASSED, 'admin opens the page': FAILED })
    expect(outcomes()).toEqual([
      ['opens the page', 'passed'],
      ['admin opens the page', 'failed']
    ])
  })

  it('is no other test whose title follows the name of the suite', () => {
    suite.title = 'admin'
    run('opens the page')
    run('admin opens the page')
    close({ 'opens the page': PASSED, 'admin opens the page': FAILED })
    expect(outcomes()).toHaveLength(2)
  })

  it('is listed as skipped when a failure before it kept it from running', () => {
    run('signs in as tom')
    close({ 'signs in as tom': FAILED }, [
      'signs in as ann',
      'signs in as bob',
      'opens the page'
    ])
    expect(outcomes()).toEqual([
      ['signs in as tom', 'failed'],
      ['signs in as ann', 'skipped'],
      ['signs in as bob', 'skipped'],
      ['opens the page', 'skipped']
    ])
  })

  // Regression: the results of the last spec file were read for the suites of every other.
  it('is skipped although a later spec file ran one of the same name', () => {
    run('signs in as tom')
    close({ 'signs in as tom': FAILED }, ['signs in as ann', 'opens the page'])
    expect(
      outcomes({ 'signs in as ann': PASSED, 'opens the page': FAILED })
    ).toEqual([
      ['signs in as tom', 'failed'],
      ['signs in as ann', 'skipped'],
      ['opens the page', 'skipped']
    ])
  })

  it('is not listed by a rerun of another test', () => {
    rerunLabel = 'opens the page'
    run('opens the page')
    close({ 'opens the page': PASSED }, ['signs in as ann'])
    expect(outcomes()).toEqual([['opens the page', 'passed']])
  })

  it('leaves the lifecycle to a spelled test that runs first', () => {
    run('opens the page')
    expect(current?.title).toBe('opens the page')
    expect(suite.state).toBe('running')
  })

  // Regression: a test started by a wrong guess ended as passed.
  it('does not pass a test that did not run', () => {
    startNextTest(ctx, suite, 'opens the page', new Set(), suite.file)
    close({ 'signs in as tom': PASSED })
    expect(outcomes()).toEqual([
      ['opens the page', 'skipped'],
      ['signs in as tom', 'passed']
    ])
  })
})
