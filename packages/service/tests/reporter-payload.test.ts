import { describe, it, expect, vi } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { TestReporter } from '../src/reporter.js'
import type { DashboardSuite } from '../src/reporter-helpers.js'

const FILE = '/proj/app.spec.ts'
const OUTER = { uid: 'suite-0-0', title: 'app', type: 'suite', file: FILE }
const INNER = { uid: 'suite-0-1', title: 'login', type: 'suite', file: FILE }
// A native screenshot is a base64 PNG of the whole device screen, a megabyte or more on a phone.
const SCREENSHOT = 'iVBORw0KGgo'.padEnd(200_000, 'A')

function run() {
  const report = vi.fn()
  const reporter = new TestReporter(
    { logFile: path.join(os.tmpdir(), 'reporter-payload.log') },
    report
  )
  const emit = (event: string, payload: Record<string, unknown>) =>
    reporter.emit(event, { cid: '0-0', specs: [FILE], ...payload })
  const screenshot = () => {
    const command = {
      command: 'takeScreenshot',
      method: 'GET',
      endpoint: '/session/:sessionId/screenshot',
      body: {}
    }
    emit('client:beforeCommand', command)
    emit('client:afterCommand', { ...command, result: { value: SCREENSHOT } })
  }
  const test = {
    type: 'test',
    uid: 'test-0-0',
    title: 'logs in',
    fullTitle: 'app login logs in',
    parent: 'login',
    file: FILE
  }
  const hook = {
    uid: 'hook-0-0',
    title: '"before each" hook for logs in',
    parent: 'login',
    file: FILE,
    hookKind: 'beforeEach'
  }
  emit('runner:start', {
    capabilities: { platformName: 'Android' },
    config: {}
  })
  emit('suite:start', OUTER)
  emit('suite:start', INNER)
  emit('hook:start', hook)
  screenshot()
  emit('hook:end', hook)
  emit('test:start', test)
  screenshot()
  emit('test:pass', test)
  emit('test:end', test)
  emit('suite:end', INNER)
  emit('suite:end', OUTER)
  return { report, reporter }
}

describe('suites sent to the dashboard', () => {
  it('leave out the commands WebdriverIO logs per test and hook', () => {
    const { report, reporter } = run()
    // The reporter itself did log the screenshots, so the payload below is what strips them.
    const own = Object.values(reporter.suites).flatMap((s) => s.tests)
    expect(JSON.stringify(own).includes(SCREENSHOT)).toBe(true)

    const sent = JSON.stringify(report.mock.calls.at(-1)![0])
    expect(sent.includes(SCREENSHOT)).toBe(false)
    expect(sent).not.toContain('"output"')
    expect(sent).not.toContain('"hooksAndTests"')
  })

  it('still carry the tree: nested suites and their tests', () => {
    const { report } = run()
    const payload = report.mock.calls.at(-1)![0] as Record<
      string,
      DashboardSuite
    >[]
    const suites = payload.flatMap((entry) => Object.values(entry))
    const outer = suites.find((s) => s.title === 'app')!
    expect(outer.suites.map((s) => s.title)).toEqual(['login'])
    expect(outer.suites[0].tests.map((t) => [t.title, t.state])).toEqual([
      ['logs in', 'passed']
    ])
    const inner = suites.find((s) => s.title === 'login')!
    expect(inner.tests.map((t) => t.title)).toEqual(['logs in'])
  })
})
