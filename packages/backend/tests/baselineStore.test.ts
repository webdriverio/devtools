import { describe, it, expect, beforeEach } from 'vitest'
import { noteWorker, workerOf } from '@wdio/devtools-shared'

import { baselineStore } from '../src/baselineStore.js'

const SUITE_UID = 'suite-1'
const TEST_UID = 'test-1'

function suite(opts: {
  start: number
  end?: number
  state?: 'passed' | 'failed' | 'pending' | 'running'
  childState?: 'passed' | 'failed' | 'pending' | 'running'
  childError?: { message: string }
}) {
  return [
    {
      [SUITE_UID]: {
        uid: SUITE_UID,
        title: 'My Suite',
        file: '/spec.ts',
        start: opts.start,
        end: opts.end,
        state: opts.state,
        tests: [
          {
            uid: TEST_UID,
            title: 'should do a thing',
            fullTitle: 'My Suite should do a thing',
            start: opts.start,
            end: opts.end,
            state: opts.childState,
            error: opts.childError
          }
        ],
        suites: []
      }
    }
  ]
}

describe('baselineStore', () => {
  beforeEach(() => {
    baselineStore.resetActiveRun()
    baselineStore.clearAll()
  })

  it('filters commands to the test time window and ignores commands outside it', () => {
    baselineStore.recordEvent('commands', [
      { timestamp: 100, command: 'before', args: [] },
      { timestamp: 250, command: 'inside', args: [] },
      { timestamp: 900, command: 'after', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 200, end: 300 }))

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.commands.map((c) => c.command)).toEqual(['inside'])
    expect(baselineStore.snapshot('does-not-exist', 'test')).toBeUndefined()
  })

  it("drops a Cucumber scenario's hooks with the rest of its earlier attempt", () => {
    const attempt = (start: number) => {
      baselineStore.recordEvent('suites', [
        {
          [SUITE_UID]: {
            uid: SUITE_UID,
            title: 'logs in',
            file: '/login.feature',
            start,
            end: start + 100,
            tests: [{ uid: TEST_UID, title: 'step', start, end: start + 50 }],
            suites: []
          }
        }
      ])
      baselineStore.recordEvent('commands', [
        {
          timestamp: start + 80,
          command: `reload-${start}`,
          args: [],
          testUid: SUITE_UID
        }
      ])
    }
    attempt(200)
    attempt(1000)
    const snap = baselineStore.snapshot(SUITE_UID, 'suite')!
    expect(snap.commands.map((c) => c.command)).toEqual(['reload-1000'])
  })

  it('drops the attempt before when a Cucumber scenario is retried without ending', () => {
    const report = (retries: number) =>
      baselineStore.recordEvent('suites', [
        {
          [SUITE_UID]: {
            uid: SUITE_UID,
            title: 'logs in',
            file: '/login.feature',
            start: 200,
            retries,
            tests: [],
            suites: []
          }
        }
      ])
    const click = (timestamp: number) =>
      baselineStore.recordEvent('commands', [
        {
          timestamp,
          command: 'click',
          args: [],
          callSource: '/page-object.ts:3',
          testUid: SUITE_UID
        }
      ])
    report(0)
    click(210)
    report(1)
    click(310)
    report(1)
    const snap = baselineStore.snapshot(SUITE_UID, 'suite')!
    expect(snap.commands.map((c) => c.timestamp)).toEqual([310])
  })

  it("keeps a parallel worker's rows and browser out of a test's snapshot", () => {
    const send = (worker: number, scope: string, data: unknown) => {
      noteWorker(data, worker)
      baselineStore.recordEvent(scope, data, worker)
    }
    const metadata = (browserName: string) => ({
      capabilities: { browserName }
    })
    send(1, 'metadata', metadata('chrome'))
    send(2, 'metadata', metadata('firefox'))
    send(1, 'suites', suite({ start: 200, end: 300 }))
    send(1, 'commands', [{ timestamp: 250, command: 'click', args: [] }])
    send(1, 'mutations', [{ timestamp: 251, type: 'childList', url: '/a' }])
    send(2, 'mutations', [{ timestamp: 252, type: 'childList', url: '/b' }])

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.mutations).toMatchObject([{ url: '/a' }])
    expect(snap.browserName).toBe('chrome')
  })

  // Regression: the history was cut at the last document of any worker, so the page of the others was lost.
  it("keeps the page each worker's test went on from in a preserved suite", () => {
    const send = (worker: number, scope: string, data: unknown) => {
      noteWorker(data, worker)
      baselineStore.recordEvent(scope, data, worker)
    }
    const opens = (worker: number, url: string, timestamp: number) =>
      send(worker, 'mutations', [
        { type: 'childList', url, timestamp, addedNodes: [{ type: 'html' }] }
      ])
    opens(1, '/left-1', 100)
    opens(1, '/one', 110)
    opens(2, '/two', 120)
    opens(3, '/of-another-suite', 130)
    for (const worker of [1, 2]) {
      const uid = `test ${worker}`
      const times = { start: 200, end: 300 }
      const tests = [{ uid, title: uid, ...times }]
      send(worker, 'suites', [
        { s: { uid: 's', title: 'Feature', ...times, tests, suites: [] } }
      ])
      send(worker, 'commands', [
        { timestamp: 250, command: 'click', args: [], testUid: uid }
      ])
    }

    baselineStore.preserve('s', 'suite')
    expect(baselineStore.pageBefore('s').map(({ url }) => url)).toEqual([
      '/one',
      '/two'
    ])
  })

  // Regression: only the workers whose tests ran a command counted, so this test's error log was lost.
  it("keeps the rows of a suite's test that ran no command on another worker", () => {
    const send = (worker: number, scope: string, data: unknown) => {
      noteWorker(data, worker)
      baselineStore.recordEvent(scope, data, worker)
    }
    const report = (worker: number, uid: string) => {
      const times = { start: 200, end: 300, state: 'failed' as const }
      const tests = [{ uid, title: uid, ...times }]
      send(worker, 'suites', [
        { s: { uid: 's', title: 'Feature', ...times, tests, suites: [] } }
      ])
    }
    const log = (worker: number, text: string) =>
      send(worker, 'consoleLogs', [
        { type: 'error', args: [text], timestamp: 250 }
      ])
    report(1, 'clicks')
    send(1, 'commands', [
      { timestamp: 220, command: 'click', args: [], testUid: 'clicks' },
      { timestamp: 280, command: 'click', args: [], testUid: 'clicks' }
    ])
    report(2, 'fails in its setup')
    log(2, 'no database')
    log(3, 'of another suite')

    const snap = baselineStore.snapshot('s', 'suite')!
    expect(snap.consoleLogs).toMatchObject([{ args: ['no database'] }])
  })

  it('keeps the tests each parallel worker reports of one suite', () => {
    const report = (
      worker: number,
      uid: string,
      state: 'passed' | 'failed',
      start: number
    ) => {
      const times = { start, end: start + 50, state }
      const tests = [{ uid, title: uid, ...times }]
      baselineStore.recordEvent(
        'suites',
        [{ s: { uid: 's', title: 'Feature', ...times, tests, suites: [] } }],
        worker
      )
    }
    const suiteNode = () => baselineStore.activeRun().nodes.get('s')
    report(1, 'first', 'failed', 100)
    // Starts once the other has ended, as a rerun does too.
    report(2, 'second', 'passed', 200)
    expect(suiteNode()?.childUids).toEqual(['first', 'second'])
    expect(suiteNode()?.state).toBeUndefined()

    report(3, 'first', 'passed', 300)
    expect(suiteNode()?.childUids).toEqual(['second', 'first'])
    report(3, 'second', 'passed', 400)
    expect(suiteNode()).toMatchObject({
      childUids: ['second'],
      state: 'passed'
    })
  })

  // Regression: the rerun took the whole suite over, so preserving it lost the tests it had not run.
  it('keeps the other tests of a suite when one of them is rerun', () => {
    const report = (worker: number, start: number, uids: string[]) => {
      const times = { start, end: start + 50, state: 'failed' }
      const tests = uids.map((uid) => ({ uid, title: uid, ...times }))
      baselineStore.recordEvent(
        'suites',
        [{ s: { uid: 's', title: 'Suite', ...times, tests, suites: [] } }],
        worker
      )
    }
    report(1, 100, ['a', 'b'])
    report(2, 200, ['a'])
    expect(baselineStore.activeRun().nodes.get('s')?.childUids).toEqual([
      'b',
      'a'
    ])
  })

  it('attributes commands by call-site line when testUid is mis-tagged (multi-test file)', () => {
    const file = '/spec.js'
    // Two tests in one file; nightwatch's per-file hooks mis-tag both tests'
    // commands with the FIRST test's uid. Source location must still split them.
    baselineStore.recordEvent('suites', [
      {
        [SUITE_UID]: {
          uid: SUITE_UID,
          title: 'Suite',
          file,
          start: 100,
          end: 400,
          tests: [
            {
              uid: 'test-A',
              title: 'A',
              fullTitle: 'Suite A',
              file,
              callSource: `${file}:5`,
              start: 100,
              end: 200
            },
            {
              uid: 'test-B',
              title: 'B',
              fullTitle: 'Suite B',
              file,
              callSource: `${file}:20`,
              start: 250,
              end: 350
            }
          ],
          suites: []
        }
      }
    ])
    baselineStore.recordEvent('commands', [
      {
        timestamp: 110,
        command: 'a1',
        args: [],
        testUid: 'test-A',
        callSource: `${file}:7:3`
      },
      {
        timestamp: 120,
        command: 'a2',
        args: [],
        testUid: 'test-A',
        callSource: `${file}:9:3`
      },
      // test B's commands are mis-tagged test-A but live below test B's line.
      {
        timestamp: 260,
        command: 'b1',
        args: [],
        testUid: 'test-A',
        callSource: `${file}:22:3`
      },
      {
        timestamp: 270,
        command: 'b2',
        args: [],
        testUid: 'test-A',
        callSource: `${file}:24:3`
      }
    ])

    const a = baselineStore.snapshot('test-A', 'test')!
    expect(a.commands.map((c) => c.command)).toEqual(['a1', 'a2'])
    const b = baselineStore.snapshot('test-B', 'test')!
    expect(b.commands.map((c) => c.command)).toEqual(['b1', 'b2'])
  })

  // Regression: the cases of a parametrized test share their source lines, so each one kept the others' commands.
  describe('the cases of a parametrized test', () => {
    const file = '/test_login.py'
    const testCase = (uid: string, start: number, end?: number) => ({
      uid,
      title: uid,
      fullTitle: uid,
      file,
      callSource: `${file}:5`,
      start,
      end
    })
    const run = (...tests: ReturnType<typeof testCase>[]) =>
      baselineStore.recordEvent('suites', [
        { [SUITE_UID]: { uid: SUITE_UID, title: 'S', file, tests, suites: [] } }
      ])
    const command = (name: string, timestamp: number, testUid: string) => ({
      timestamp,
      command: name,
      args: [],
      testUid,
      callSource: `${file}:7`
    })
    const commandsOf = (uid: string) =>
      baselineStore.snapshot(uid, 'test')!.commands.map((c) => c.command)

    beforeEach(() => {
      run(testCase('case[a]', 100, 200), testCase('case[b]', 110, 210))
      baselineStore.recordEvent('commands', [
        command('a1', 120, 'case[a]'),
        command('b1', 125, 'case[b]'),
        command('a2', 130, 'case[a]')
      ])
    })

    it('each keep their own commands when they run at the same time', () => {
      expect(commandsOf('case[a]')).toEqual(['a1', 'a2'])
      expect(commandsOf('case[b]')).toEqual(['b1'])
      const suiteCommands = baselineStore.snapshot(SUITE_UID, 'suite')!.commands
      expect(suiteCommands).toHaveLength(3)
    })

    it("a second attempt of one leaves the others' commands", () => {
      run(testCase('case[a]', 300), testCase('case[b]', 110, 210))
      expect(commandsOf('case[b]')).toEqual(['b1'])
    })
  })

  // Regression: a test titled by a template has no known source lines, so its commands counted for every test that ran beside it.
  describe("a parallel worker's commands with no test's source lines", () => {
    const test = (uid: string, start: number, end?: number) => ({
      uid,
      title: uid,
      start,
      end
    })
    const report = (
      worker: number,
      uid: string,
      tests: ReturnType<typeof test>[],
      commands: { command: string; timestamp: number; testUid?: string }[]
    ) => {
      const rows = commands.map((c) => ({
        args: [],
        callSource: `/${uid}.js:7`,
        ...c
      }))
      noteWorker(rows, worker)
      baselineStore.recordEvent(
        'suites',
        [{ [uid]: { uid, title: uid, tests, suites: [] } }],
        worker
      )
      baselineStore.recordEvent('commands', rows, worker)
    }
    const commandsOf = (uid: string, scope: 'test' | 'suite' = 'test') =>
      baselineStore.snapshot(uid, scope)!.commands.map((c) => c.command)

    beforeEach(() => {
      report(
        1,
        'login',
        [test('logs in', 100, 300)],
        [
          { command: 'l1', timestamp: 120, testUid: 'logs in' },
          { command: 'l2', timestamp: 180 }
        ]
      )
      report(
        2,
        'dropdown',
        [test('picks 1', 110, 200), test('picks 2', 200)],
        [
          { command: 'd1', timestamp: 130, testUid: 'picks 1' },
          { command: 'd2', timestamp: 140 },
          { command: 'd3', timestamp: 210, testUid: 'picks 2' }
        ]
      )
    })

    it('stay with the test they are tagged with, or with their worker', () => {
      expect(commandsOf('logs in')).toEqual(['l1', 'l2'])
      expect(commandsOf('picks 1')).toEqual(['d1', 'd2'])
      expect(commandsOf('picks 2')).toEqual(['d3'])
      expect(commandsOf('dropdown', 'suite')).toEqual(['d1', 'd2', 'd3'])
    })

    it('go by the time window when their tag is of a test that had ended', () => {
      report(
        2,
        'dropdown',
        [test('picks 1', 110, 200), test('picks 2', 200, 400)],
        [{ command: 'd4', timestamp: 350, testUid: 'picks 1' }]
      )
      expect(commandsOf('picks 2')).toEqual(['d3', 'd4'])
    })
  })

  it('applies replaceCommand so late-attached fields (e.g. screenshots) survive into the snapshot', () => {
    baselineStore.recordEvent('commands', [
      { timestamp: 250, command: 'getText', args: ['#flash'] }
    ])
    // The adapter re-sends the command once a screenshot is attached.
    baselineStore.recordEvent('replaceCommand', {
      oldTimestamp: 250,
      command: {
        timestamp: 250,
        command: 'getText',
        args: ['#flash'],
        screenshot: 'data:image/png;base64,AAAA'
      }
    })
    baselineStore.recordEvent('suites', suite({ start: 200, end: 300 }))

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.commands).toHaveLength(1)
    expect(snap.commands[0].screenshot).toBe('data:image/png;base64,AAAA')
  })

  it('keeps an indirectly-issued command (no call site) via the time window', () => {
    const file = '/spec.js'
    baselineStore.recordEvent('suites', [
      {
        [SUITE_UID]: {
          uid: SUITE_UID,
          title: 'Suite',
          file,
          start: 100,
          end: 300,
          tests: [
            {
              uid: TEST_UID,
              title: 'A',
              fullTitle: 'Suite A',
              file,
              callSource: `${file}:5`,
              start: 100,
              end: 300
            }
          ],
          suites: []
        }
      }
    ])
    baselineStore.recordEvent('commands', [
      { timestamp: 120, command: 'click', args: [], callSource: `${file}:7` },
      // assertion-internal getText: no resolvable call site, but in-window.
      { timestamp: 150, command: 'getText', args: [] }
    ])

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.commands.map((c) => c.command)).toEqual(['click', 'getText'])
  })

  it('drops a re-executed test’s previous commands so only the latest attempt is kept', () => {
    // First attempt: 2 commands tagged with the test uid.
    baselineStore.recordEvent('commands', [
      { timestamp: 100, command: 'url', args: [], testUid: TEST_UID },
      { timestamp: 110, command: 'getText', args: [], testUid: TEST_UID }
    ])
    baselineStore.recordEvent('suites', suite({ start: 100, end: 200 }))

    // The test re-executes (new run: start strictly after the previous end),
    // then sends its second attempt's commands.
    baselineStore.recordEvent('suites', suite({ start: 500, end: 600 }))
    baselineStore.recordEvent('commands', [
      { timestamp: 510, command: 'url', args: [], testUid: TEST_UID },
      { timestamp: 520, command: 'getText', args: [], testUid: TEST_UID }
    ])

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.commands.map((c) => c.timestamp)).toEqual([510, 520])
  })

  // Regression: a pytest-xdist worker's commands and the controller's "running" travel on two sockets.
  it('keeps the commands that arrive before word that their waiting test began', () => {
    const tree = (start: number, state: 'pending' | 'running') =>
      suite({
        start,
        end: state === 'pending' ? start : undefined,
        childState: state
      })
    baselineStore.recordEvent('suites', tree(100, 'pending'))
    baselineStore.recordEvent('commands', [
      { timestamp: 505, command: 'get', args: [], testUid: TEST_UID }
    ])
    baselineStore.recordEvent('suites', tree(500, 'running'))
    const rows = () =>
      baselineStore.snapshot(TEST_UID, 'test')!.commands.map((c) => c.timestamp)
    expect(rows()).toEqual([505])

    // A rerun announces the test again, which does leave the first attempt.
    baselineStore.recordEvent('suites', suite({ start: 500, end: 600 }))
    baselineStore.recordEvent('suites', tree(900, 'pending'))
    expect(rows()).toEqual([])
  })

  it('replaces (not unions) the time window when a new run is detected', () => {
    baselineStore.recordEvent(
      'suites',
      suite({
        start: 100,
        end: 200,
        state: 'failed',
        childState: 'failed',
        childError: { message: 'old failure' }
      })
    )
    baselineStore.recordEvent('commands', [
      { timestamp: 150, command: 'first-run', args: [] }
    ])
    // Incoming.start > previous.end → isNewRun
    baselineStore.recordEvent(
      'suites',
      suite({ start: 500, end: 600, state: 'passed', childState: 'passed' })
    )
    baselineStore.recordEvent('commands', [
      { timestamp: 550, command: 'second-run', args: [] }
    ])

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.window).toEqual({ start: 500, end: 600 })
    expect(snap.commands.map((c) => c.command)).toEqual(['second-run'])
    // State + error reset on the new run — no stale failure leak.
    expect(snap.test.state).toBe('passed')
    expect(snap.test.error).toBeUndefined()
  })

  it('keeps only the latest attempt when the commands carry another uid than the test row', () => {
    // The WebdriverIO service tags a test's commands with its own uid, not the
    // reporter's; Nightwatch's per-file hooks tag them with the first test's.
    const file = '/spec.ts'
    const attempt = (start: number, end: number) => [
      {
        [SUITE_UID]: {
          uid: SUITE_UID,
          title: 'Suite',
          file,
          start,
          end,
          tests: [
            {
              uid: TEST_UID,
              title: 'scrolls',
              fullTitle: 'Suite scrolls',
              file,
              callSource: `${file}:2`,
              start,
              end,
              state: 'failed'
            }
          ],
          suites: []
        }
      }
    ]
    const call = (timestamp: number, command: string) => ({
      timestamp,
      command,
      args: [],
      testUid: 'tagged-by-the-adapter',
      callSource: `${file}:3:5`
    })
    baselineStore.recordEvent('suites', attempt(100, 200))
    baselineStore.recordEvent('commands', [call(150, 'first-attempt')])
    baselineStore.recordEvent('suites', attempt(500, 600))
    baselineStore.recordEvent('commands', [call(550, 'second-attempt')])

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.commands.map((c) => c.command)).toEqual(['second-attempt'])
  })

  it("leaves a parallel sibling's commands that ran inside the re-run test's previous attempt", () => {
    const file = '/spec.ts'
    const tests = (start: number) => [
      {
        uid: TEST_UID,
        title: 'a',
        fullTitle: 'Suite a',
        file,
        callSource: `${file}:2`,
        start,
        end: start + 100
      },
      {
        uid: 'sibling',
        title: 'b',
        fullTitle: 'Suite b',
        file,
        callSource: `${file}:10`,
        start: 100,
        end: 200
      }
    ]
    const frame = (start: number) => [
      {
        [SUITE_UID]: {
          uid: SUITE_UID,
          title: 'Suite',
          file,
          start: 100,
          end: start + 100,
          tests: tests(start),
          suites: []
        }
      }
    ]
    const call = (timestamp: number, line: number) => ({
      timestamp,
      command: `line-${line}@${timestamp}`,
      args: [],
      testUid: 'tagged-by-the-adapter',
      callSource: `${file}:${line}:5`
    })
    baselineStore.recordEvent('suites', frame(100))
    baselineStore.recordEvent('commands', [call(150, 3), call(160, 11)])
    baselineStore.recordEvent('suites', frame(500))

    const sibling = baselineStore.snapshot('sibling', 'test')!
    expect(sibling.commands.map((c) => c.command)).toEqual(['line-11@160'])
  })

  it("rolls a failing descendant's state + error up to a suite-scope snapshot", () => {
    baselineStore.recordEvent('commands', [
      { timestamp: 150, command: 'click', args: [] }
    ])
    baselineStore.recordEvent(
      'suites',
      suite({
        start: 100,
        end: 200,
        childState: 'failed',
        childError: { message: 'expected X, got Y' }
      })
    )

    const snap = baselineStore.snapshot(SUITE_UID, 'suite')!
    expect(snap.test.state).toBe('failed')
    expect(snap.test.error?.message).toBe('expected X, got Y')
    expect(snap.steps?.[0]).toMatchObject({
      uid: TEST_UID,
      state: 'failed'
    })
  })

  it('preserve refuses an empty-command snapshot', () => {
    baselineStore.recordEvent('suites', suite({ start: 100, end: 200 }))
    expect(baselineStore.preserve(TEST_UID, 'test')).toBeUndefined()
    expect(baselineStore.get(TEST_UID)).toBeUndefined()
  })

  it('preserve stores; clearAll wipes every baseline and returns their uids', () => {
    baselineStore.recordEvent('commands', [
      { timestamp: 150, command: 'click', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 100, end: 200 }))

    const attempt = baselineStore.preserve(TEST_UID, 'test')!
    expect(baselineStore.get(TEST_UID)).toBe(attempt)

    expect(baselineStore.clearAll()).toEqual([TEST_UID])
    expect(baselineStore.get(TEST_UID)).toBeUndefined()
  })

  it('clear(uid) removes only the named baseline and returns whether it existed', () => {
    baselineStore.recordEvent('commands', [
      { timestamp: 150, command: 'click', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 100, end: 200 }))
    baselineStore.preserve(TEST_UID, 'test')

    expect(baselineStore.clear(TEST_UID)).toBe(true)
    expect(baselineStore.clear(TEST_UID)).toBe(false)
    expect(baselineStore.get(TEST_UID)).toBeUndefined()
  })

  it('getPair returns the stored baseline and a fresh snapshot of the latest run', () => {
    // First run: capture + preserve a baseline
    baselineStore.recordEvent('commands', [
      { timestamp: 150, command: 'first', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 100, end: 200 }))
    const baseline = baselineStore.preserve(TEST_UID, 'test')!

    // Second run: new commands within a new time window
    baselineStore.recordEvent(
      'suites',
      suite({ start: 500, end: 600, childState: 'passed' })
    )
    baselineStore.recordEvent('commands', [
      { timestamp: 550, command: 'second', args: [] }
    ])

    const pair = baselineStore.getPair(TEST_UID, 'test')
    expect(pair.baseline).toBe(baseline)
    expect(pair.latest?.commands.map((c) => c.command)).toEqual(['second'])
  })

  it('getPair returns latest only when no baseline has been preserved', () => {
    baselineStore.recordEvent('commands', [
      { timestamp: 150, command: 'live', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 100, end: 200 }))

    const pair = baselineStore.getPair(TEST_UID, 'test')
    expect(pair.baseline).toBeUndefined()
    expect(pair.latest?.commands.map((c) => c.command)).toEqual(['live'])
  })

  it('rolls a passing descendant up to a suite without explicit state', () => {
    baselineStore.recordEvent('commands', [
      { timestamp: 150, command: 'ok', args: [] }
    ])
    // Suite has no explicit state; child passes → rollup yields 'passed'
    baselineStore.recordEvent('suites', [
      {
        [SUITE_UID]: {
          uid: SUITE_UID,
          title: 'parent',
          file: '/spec.ts',
          start: 100,
          end: 200,
          tests: [
            {
              uid: TEST_UID,
              title: 'child',
              fullTitle: 'parent child',
              start: 100,
              end: 200,
              state: 'passed'
            }
          ],
          suites: []
        }
      }
    ])

    const snap = baselineStore.snapshot(SUITE_UID, 'suite')!
    expect(snap.test.state).toBe('passed')
  })

  it('filters consoleLogs to the test time window', () => {
    baselineStore.recordEvent('consoleLogs', [
      { type: 'log', args: ['before'], timestamp: 100 },
      { type: 'log', args: ['inside'], timestamp: 250 },
      { type: 'log', args: ['after'], timestamp: 900 }
    ])
    baselineStore.recordEvent('commands', [
      { timestamp: 250, command: 'click', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 200, end: 300 }))

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.consoleLogs.map((c) => c.args[0])).toEqual(['inside'])
  })

  it('filters mutations to the test time window', () => {
    baselineStore.recordEvent('mutations', [
      { type: 'attributes', timestamp: 100, addedNodes: [], removedNodes: [] },
      { type: 'attributes', timestamp: 250, addedNodes: [], removedNodes: [] },
      { type: 'attributes', timestamp: 900, addedNodes: [], removedNodes: [] }
    ])
    baselineStore.recordEvent('commands', [
      { timestamp: 250, command: 'click', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 200, end: 300 }))

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(
      snap.mutations.map((m) => (m as { timestamp: number }).timestamp)
    ).toEqual([250])
  })

  it('filters order events to the test time window, on their document clock', () => {
    baselineStore.recordEvent('orderEvents', [
      { doc: 100, seq: 1, t: 0, kind: 'timer' },
      {
        doc: 100,
        seq: 2,
        t: 150,
        kind: 'answer',
        method: 'GET',
        url: '/user',
        call: 0
      },
      { doc: 100, seq: 3, t: 800, kind: 'timer' }
    ])
    baselineStore.recordEvent('commands', [
      { timestamp: 250, command: 'click', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 200, end: 300 }))

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.orderEvents?.map((e) => e.seq)).toEqual([2])
  })

  it('leaves order events out of a run that recorded none', () => {
    baselineStore.recordEvent('commands', [
      { timestamp: 250, command: 'click', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 200, end: 300 }))

    expect(baselineStore.snapshot(TEST_UID, 'test')).not.toHaveProperty(
      'orderEvents'
    )
  })

  it('filters networkRequests by span overlap with the window', () => {
    baselineStore.recordEvent('networkRequests', [
      // ends before window
      {
        id: '1',
        startTime: 50,
        endTime: 150,
        url: '/a',
        method: 'GET',
        timestamp: 50,
        type: 'fetch'
      },
      // overlaps window
      {
        id: '2',
        startTime: 250,
        endTime: 280,
        url: '/b',
        method: 'GET',
        timestamp: 250,
        type: 'fetch'
      },
      // starts after window
      {
        id: '3',
        startTime: 500,
        endTime: 600,
        url: '/c',
        method: 'GET',
        timestamp: 500,
        type: 'fetch'
      }
    ])
    baselineStore.recordEvent('commands', [
      { timestamp: 250, command: 'click', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 200, end: 300 }))

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.networkRequests.map((r) => r.url)).toEqual(['/b'])
  })

  it('keeps rows whose startTime is on a performance.now() clock', () => {
    const t0 = 1_800_000_000_000
    baselineStore.recordEvent('networkRequests', [
      // page collector fetch: startTime/endTime are the page's performance.now()
      {
        id: 'page',
        startTime: 1200,
        endTime: 1300,
        url: '/api/user',
        method: 'GET',
        timestamp: t0 + 250,
        type: 'fetch',
        responseBody: '{"name":"Ada"}'
      },
      // Resource Timing: startTime is page-relative, timestamp is epoch
      {
        id: 'rt',
        startTime: 900,
        endTime: 950,
        url: '/app.js',
        method: '',
        timestamp: t0 + 210,
        type: 'script',
        source: 'resource-timing'
      },
      // service BiDi row: startTime/endTime are Node's performance.now()
      {
        id: 'bidi',
        startTime: 5000,
        endTime: 5040,
        url: '/api/settings',
        method: 'GET',
        timestamp: t0 + 260,
        wallTime: t0 + 260,
        type: 'fetch'
      },
      // starts before the window, its page-clock duration ends inside it
      {
        id: 'spanning',
        startTime: 100,
        endTime: 200,
        url: '/api/slow',
        method: 'GET',
        timestamp: t0 + 150,
        type: 'fetch'
      },
      // a driver row still waiting for its response when the test ended
      {
        id: 'pending',
        startTime: t0 + 100,
        url: '/api/hang',
        method: 'GET',
        timestamp: t0 + 100,
        wallTime: t0 + 100,
        type: 'fetch'
      },
      // outside the window on the epoch clock
      {
        id: 'late',
        startTime: 9000,
        endTime: 9010,
        url: '/api/late',
        method: 'GET',
        timestamp: t0 + 900,
        type: 'fetch'
      }
    ])
    baselineStore.recordEvent('commands', [
      { timestamp: t0 + 250, command: 'click', args: [] }
    ])
    baselineStore.recordEvent(
      'suites',
      suite({ start: t0 + 200, end: t0 + 300 })
    )

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.networkRequests.map((r) => r.id)).toEqual([
      'page',
      'rt',
      'bidi',
      'spanning',
      'pending'
    ])
    expect(snap.networkRequests[0].responseBody).toBe('{"name":"Ada"}')
  })

  it('preserve returns undefined when the uid has no recorded node', () => {
    expect(baselineStore.preserve('unknown-uid', 'test')).toBeUndefined()
  })

  it('preserve at suite scope captures the parent windowing leaf commands', () => {
    baselineStore.recordEvent('commands', [
      { timestamp: 150, command: 'one', args: [] },
      { timestamp: 250, command: 'two', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 100, end: 300 }))

    const attempt = baselineStore.preserve(SUITE_UID, 'suite')!
    expect(attempt.scope).toBe('suite')
    expect(attempt.commands.map((c) => c.command)).toEqual(['one', 'two'])
  })

  it('recordEvent ignores falsy data', () => {
    // No throw and no side effect
    baselineStore.recordEvent('commands', null)
    baselineStore.recordEvent('commands', undefined)
    baselineStore.recordEvent('commands', 0 as never)

    baselineStore.recordEvent('suites', suite({ start: 100, end: 200 }))
    // Empty array also no-ops without throwing
    baselineStore.recordEvent('commands', [])
    expect(baselineStore.snapshot(TEST_UID, 'test')?.commands ?? []).toEqual([])
  })

  it('recordEvent merges sources via assign', () => {
    baselineStore.recordEvent('sources', { '/a.ts': 'A' })
    baselineStore.recordEvent('sources', { '/b.ts': 'B' })
    baselineStore.recordEvent('commands', [
      { timestamp: 150, command: 'click', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 100, end: 200 }))

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.sources).toEqual({ '/a.ts': 'A', '/b.ts': 'B' })
  })

  it('networkRequests are deduped by id across multiple recordEvent calls', () => {
    const base = {
      startTime: 250,
      endTime: 260,
      method: 'GET',
      timestamp: 250,
      type: 'fetch'
    }
    baselineStore.recordEvent('networkRequests', [
      { id: '1', url: '/a', ...base }
    ])
    baselineStore.recordEvent('networkRequests', [
      { id: '1', url: '/a-updated', ...base },
      { id: '2', url: '/b', ...base }
    ])
    baselineStore.recordEvent('commands', [
      { timestamp: 250, command: 'click', args: [] }
    ])
    baselineStore.recordEvent('suites', suite({ start: 200, end: 300 }))

    const snap = baselineStore.snapshot(TEST_UID, 'test')!
    expect(snap.networkRequests.map((r) => r.url)).toEqual(['/a-updated', '/b'])
  })

  it('rolls a running descendant up so a suite without explicit state shows running', () => {
    baselineStore.recordEvent('commands', [
      { timestamp: 150, command: 'go', args: [] }
    ])
    baselineStore.recordEvent('suites', [
      {
        [SUITE_UID]: {
          uid: SUITE_UID,
          title: 'parent',
          file: '/spec.ts',
          start: 100,
          end: 200,
          tests: [
            {
              uid: TEST_UID,
              title: 'child',
              fullTitle: 'parent child',
              start: 100,
              state: 'running'
            }
          ],
          suites: []
        }
      }
    ])

    const snap = baselineStore.snapshot(SUITE_UID, 'suite')!
    expect(snap.test.state).toBe('running')
  })
  it('keeps the browser a test ran on once it ends, whatever session starts next', () => {
    const metadata = (browserName: string) =>
      baselineStore.recordEvent('metadata', { capabilities: { browserName } })
    metadata('firefox')
    baselineStore.recordEvent('suites', suite({ start: 100 }))
    baselineStore.recordEvent('suites', suite({ start: 100, end: 200 }))
    metadata('chrome')
    baselineStore.recordEvent('suites', suite({ start: 100, end: 200 }))
    baselineStore.recordEvent('commands', [
      { timestamp: 150, command: 'click', args: [], testUid: TEST_UID }
    ])

    expect(baselineStore.snapshot(TEST_UID, 'test')?.browserName).toBe(
      'firefox'
    )
    // A rerun of the test starts a new attempt, which takes the session it runs on.
    baselineStore.recordEvent('suites', suite({ start: 300, end: 400 }))
    expect(baselineStore.snapshot(TEST_UID, 'test')?.browserName).toBe('chrome')
  })
})

// Preserve & Rerun never needed either of these, so both were dropped on the
// floor. A trace built from the accumulated run does need them: `metadata`
// carries the session identity and capabilities the viewer reads, and `logs`
// is the transcript's source.
describe('baselineStore — scopes the trace export reads', () => {
  beforeEach(() => {
    baselineStore.resetActiveRun()
  })

  it('keeps one stored page resource per URL, and every read of one', () => {
    const css = {
      url: 'https://x/site.css',
      kind: 'stylesheet',
      mimeType: 'text/css',
      data: 'cHt9',
      size: 3
    }
    baselineStore.recordEvent('pageResources', [css])
    baselineStore.recordEvent('pageResources', [{ ...css, data: 'b3RoZXI=' }])
    baselineStore.recordEvent('pageResources', 'not-an-array')
    baselineStore.recordEvent('pageResources', [
      { url: 'https://x/bad.css', kind: 'stylesheet', mimeType: 'text/css' },
      { ...css, url: 'https://x/notb64.css', data: '%%%' },
      null
    ])
    baselineStore.recordEvent('resourceReReads', [{ url: css.url }, null])
    baselineStore.recordEvent('resourceReReads', [
      { url: css.url, startedAt: 5, loadedAt: 1 }
    ])
    expect(baselineStore.activeRun().pageResources).toEqual([css])
    expect(baselineStore.activeRun().resourceReReads).toHaveLength(1)
  })

  it('keeps the latest metadata frame', () => {
    baselineStore.recordEvent('metadata', { sessionId: 'a' })
    baselineStore.recordEvent('metadata', { sessionId: 'b' })
    expect(baselineStore.activeRun().metadata).toEqual({ sessionId: 'b' })
  })

  it('appends log frames in arrival order and ignores a non-array', () => {
    baselineStore.recordEvent('logs', ['one'])
    baselineStore.recordEvent('logs', ['two', 'three'])
    baselineStore.recordEvent('logs', 'not-an-array')
    expect(baselineStore.activeRun().traceLogs).toEqual(['one', 'two', 'three'])
  })

  // Both are streams an adapter that exports through the backend has to send,
  // because it has no in-process handle to the exporter.
  it('accumulates action snapshots and screencast frames', () => {
    baselineStore.recordEvent('actionSnapshots', [
      { timestamp: 1, command: 'clickElement', elements: [{ selector: '#go' }] }
    ])
    baselineStore.recordEvent('screencastFrames', [{ data: 'a', timestamp: 1 }])
    baselineStore.recordEvent('screencastFrames', [{ data: 'b', timestamp: 2 }])
    baselineStore.recordEvent('actionSnapshots', 'not-an-array')

    expect(baselineStore.activeRun().actionSnapshots).toHaveLength(1)
    expect(
      baselineStore.activeRun().screencastFrames.map((f) => f.data)
    ).toEqual(['a', 'b'])
  })

  it('keeps a native page source only when it is a non-empty string from a known platform', () => {
    const sent = [
      {
        timestamp: 1,
        command: 'click',
        pageSource: '<hierarchy/>',
        platform: 'ios'
      },
      { timestamp: 2, command: 'click', pageSource: '  ', platform: 'windows' },
      { timestamp: 3, command: 'click', pageSource: 42 },
      'junk',
      null
    ]
    noteWorker(sent, 7)
    baselineStore.recordEvent('actionSnapshots', sent)

    const stored = baselineStore.activeRun().actionSnapshots
    expect(stored.map((s) => s.timestamp)).toEqual([1, 2, 3])
    expect(stored[0]).toMatchObject({
      pageSource: '<hierarchy/>',
      platform: 'ios'
    })
    expect(stored[1]).not.toHaveProperty('pageSource')
    expect(stored[1]).not.toHaveProperty('platform')
    expect(stored[2]).not.toHaveProperty('pageSource')
    // Otherwise a test's own trace takes the pictures of the one beside it.
    expect(stored.map(workerOf)).toEqual([7, 7, 7])
  })

  it('starts a new run with neither carried over', () => {
    baselineStore.recordEvent('metadata', { sessionId: 'a' })
    baselineStore.recordEvent('logs', ['one'])
    baselineStore.resetActiveRun()
    expect(baselineStore.activeRun().metadata).toBeUndefined()
    expect(baselineStore.activeRun().traceLogs).toEqual([])
  })
})
