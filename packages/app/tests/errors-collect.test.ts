import { describe, it, expect } from 'vitest'
import { failureClues, type CommandLog } from '@wdio/devtools-shared'

import { collectErrors } from '../src/components/workbench/errors/collect.js'
import type {
  SuiteStatsFragment,
  TestStatsFragment
} from '../src/controller/types.js'

function command(overrides: Partial<CommandLog>): CommandLog {
  return {
    command: 'click',
    args: [],
    timestamp: 0,
    ...overrides
  }
}

function suiteMap(
  ...suites: SuiteStatsFragment[]
): Record<string, SuiteStatsFragment>[] {
  return [Object.fromEntries(suites.map((s) => [s.uid, s]))]
}

function failedTest(overrides: Partial<TestStatsFragment>): TestStatsFragment {
  return {
    uid: 't1',
    state: 'failed',
    ...overrides
  }
}

const NOTHING_RECORDED = { commands: [], networkRequests: [], consoleLogs: [] }

describe('collectErrors', () => {
  it('returns an empty list when nothing failed', () => {
    expect(collectErrors([], [])).toEqual([])
    expect(collectErrors(undefined, undefined)).toEqual([])
    expect(
      collectErrors(
        [command({ command: 'click' })],
        suiteMap({
          uid: 's1',
          state: 'passed',
          tests: [failedTest({ state: 'passed' })]
        })
      )
    ).toEqual([])
  })

  it('gives an error only the test has the shape of a row, so it can be explained', () => {
    const [error] = collectErrors(
      [],
      suiteMap({
        uid: 's1',
        state: 'failed',
        tests: [
          failedTest({
            error: {
              name: 'Error',
              message: 'Cannot locate option with text: Option 9'
            },
            end: new Date(5000)
          })
        ]
      })
    )
    expect(error!.command).toBeUndefined()
    expect(failureClues(error!.asRow!, NOTHING_RECORDED)[0]?.headline).toBe(
      'The list has no option with text "Option 9"'
    )
  })

  it('collects failed commands with title, message, stack and source', () => {
    const errors = collectErrors(
      [
        command({
          command: 'expect',
          title: 'expect(el).toHaveText',
          callSource: 'file:///spec.ts:12:3',
          error: {
            name: 'Error',
            message: 'expected foo, got bar',
            stack: 'at spec.ts:12'
          },
          timestamp: 100
        })
      ],
      []
    )
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      title: 'expect(el).toHaveText',
      message: 'expected foo, got bar',
      stack: 'at spec.ts:12',
      callSource: 'file:///spec.ts:12:3',
      timestamp: 100
    })
  })

  it('exposes only the fields the panel renders', () => {
    // A command row carries the command too: the cause panel and the agent prompt read what ran around it.
    const [fromCommand] = collectErrors(
      [
        command({
          command: 'click',
          callSource: 'file:///spec.ts:9:3',
          error: { name: 'Error', message: 'boom', stack: 'at spec.ts:9' },
          timestamp: 100
        })
      ],
      []
    )
    const [fromTest] = collectErrors(
      [],
      suiteMap({
        uid: 's',
        state: 'failed',
        tests: [
          failedTest({
            uid: 'a',
            title: 'the scenario',
            callSource: 'spec.ts:14:3',
            error: { name: 'Error', message: 'hook failed' }
          })
        ]
      })
    )

    expect(Object.keys(fromCommand).sort()).toEqual([
      'actual',
      'callSource',
      'command',
      'expected',
      'message',
      'stack',
      'timestamp',
      'title'
    ])
    // A test row has no command behind it, so it carries no timestamp either.
    expect(Object.keys(fromTest).sort()).toEqual([
      'actual',
      'callSource',
      'expected',
      'message',
      'stack',
      'title'
    ])
  })

  it('falls back to the command name when there is no title', () => {
    const [error] = collectErrors(
      [
        command({
          command: 'navigateTo',
          error: { name: 'Error', message: 'boom' }
        })
      ],
      []
    )
    expect(error.title).toBe('navigateTo')
  })

  it('orders command errors by timestamp', () => {
    const errors = collectErrors(
      [
        command({
          command: 'second',
          error: { name: 'Error', message: 'b' },
          timestamp: 200
        }),
        command({
          command: 'first',
          error: { name: 'Error', message: 'a' },
          timestamp: 100
        })
      ],
      []
    )
    expect(errors.map((e) => e.message)).toEqual(['a', 'b'])
  })

  it('collects failed tests from nested suites', () => {
    const errors = collectErrors(
      [],
      suiteMap({
        uid: 'feature',
        state: 'failed',
        suites: [
          {
            uid: 'scenario',
            state: 'failed',
            tests: [
              failedTest({
                uid: 'step-1',
                title: 'Then it should pass',
                fullTitle: 'Scenario > Then it should pass',
                callSource: 'steps.ts:8:1',
                error: { name: 'AssertionError', message: 'nope' }
              })
            ]
          }
        ]
      })
    )
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      title: 'Scenario > Then it should pass',
      message: 'nope',
      callSource: 'steps.ts:8:1'
    })
    // Nothing timed a test-level failure, so it has no ordering key.
    expect(errors[0].timestamp).toBeUndefined()
  })

  it('collects a suite carrying its own error after a stopped rerun', () => {
    const errors = collectErrors(
      [],
      suiteMap({
        uid: 'login',
        fullTitle: 'login suite',
        state: 'failed',
        tests: [],
        error: {
          name: 'TestStoppedError',
          message: 'Run exited before reporting (exit code 1)'
        }
      })
    )
    expect(errors).toEqual([
      {
        title: 'login suite',
        message: 'Run exited before reporting (exit code 1)',
        stack: undefined,
        callSource: undefined
      }
    ])
  })

  it('reads the first entry of errors[] when error is absent', () => {
    const [error] = collectErrors(
      [],
      suiteMap({
        uid: 's',
        state: 'failed',
        tests: [
          failedTest({
            uid: 'a',
            errors: [{ name: 'Error', message: 'from errors array' } as Error]
          })
        ]
      })
    )
    expect(error.message).toBe('from errors array')
  })

  it('ignores failed tests that carry no error payload', () => {
    const errors = collectErrors(
      [],
      suiteMap({
        uid: 's',
        state: 'failed',
        tests: [failedTest({ uid: 'a' })]
      })
    )
    expect(errors).toEqual([])
  })

  it("puts a test's own error among its rows, by the attempt and scenario they name", () => {
    const rowFor = (row: Partial<CommandLog>) =>
      collectErrors(
        [command(row)],
        suiteMap({
          uid: 's1',
          state: 'failed',
          tests: [
            failedTest({
              retries: 1,
              error: { name: 'Error', message: 'boom' },
              end: new Date(5000)
            })
          ]
        })
      )[0]!.asRow
    // Not every adapter stamps its rows with the attempt.
    expect(rowFor({ testUid: 't1' })).not.toHaveProperty('attempt')
    expect(rowFor({ testUid: 't1', attempt: 1 })).toMatchObject({ attempt: 1 })
    expect(rowFor({ testUid: 'scenario', stepUid: 't1' })).toMatchObject({
      testUid: 'scenario'
    })
  })

  // Regression: an earlier attempt's rows named the attempt a retry failed in.
  it('takes the attempt of a retried test from what that attempt ran', () => {
    const errorOf = (timestamp: number) =>
      collectErrors(
        [command({ testUid: 't1', attempt: 0, timestamp })],
        suiteMap({
          uid: 's1',
          state: 'failed',
          tests: [
            failedTest({
              retries: 1,
              error: { name: 'Error', message: 'boom' },
              start: new Date(3000),
              end: new Date(5000)
            })
          ]
        })
      )[0]!
    expect(errorOf(1000)).toMatchObject({ asRow: { attempt: 1 }, since: 3000 })
    expect(errorOf(4000)).toMatchObject({ asRow: { attempt: 0 }, since: 3000 })
  })

  // Regression: the values the panel splits off a message were lost to its cause.
  it("keeps the values in a test's own error for what explains it", () => {
    const message =
      'Expect title to be equal\n\nExpected: "Secure Area"\nReceived: "Login"'
    const [error] = collectErrors(
      [],
      suiteMap({
        uid: 's1',
        state: 'failed',
        tests: [
          failedTest({
            error: { name: 'Error', message: `\u001b[31m${message}\u001b[39m` },
            end: new Date(5000)
          })
        ]
      })
    )
    expect(error!.asRow!.error!.message).toBe(message)
    expect(failureClues(error!.asRow!, NOTHING_RECORDED)).not.toEqual([])
  })

  it("lists a trace's test that failed with its own error, with what explains it", () => {
    const message = 'Cannot locate option with text: Option 9'
    const groups = [
      {
        group: {
          callId: 'call@1',
          title: 'picks an option',
          startTime: 0,
          endTime: 50,
          failed: true,
          error: message,
          children: [{ commandIndex: 0 }]
        }
      }
    ]
    const passed = command({ command: 'getText', timestamp: 40 })
    const [error, ...more] = collectErrors([passed], undefined, groups)

    expect(more).toEqual([])
    expect(error).toMatchObject({ title: 'picks an option', message })
    expect(failureClues(error.asRow!, NOTHING_RECORDED)[0]?.headline).toBe(
      'The list has no option with text "Option 9"'
    )
    const failed = { ...passed, error: { name: 'Error', message } }
    expect(collectErrors([failed], undefined, groups)).toHaveLength(1)
  })

  it('dedupes a test failure that only echoes a command failure', () => {
    const shared = 'expect(locator).toHaveText failed'
    const errors = collectErrors(
      [
        command({
          command: 'expect',
          error: { name: 'Error', message: shared },
          timestamp: 5
        })
      ],
      suiteMap({
        uid: 's',
        state: 'failed',
        tests: [
          failedTest({
            uid: 'a',
            title: 'the scenario',
            error: { name: 'Error', message: shared }
          })
        ]
      })
    )
    expect(errors).toHaveLength(1)
    // The command's row survives: it is headed by the action, not by the test.
    expect(errors[0].title).toBe('expect')
  })

  it('dedupes a Cucumber assertion listed as both a command and a reworded test error', () => {
    // The matcher failure that expect-webdriverio reports: headline + diff.
    const matcherMessage =
      'Expect $(`#flash`) to have text\n\n' +
      'Expected: StringContaining "You logged into a secure area!"\n' +
      'Received: "Your username is invalid!"'
    const errors = collectErrors(
      [
        command({
          command: 'expect.toHaveText',
          title: 'expect.toHaveText',
          callSource: 'steps.ts:34:3',
          error: { name: 'Error', message: matcherMessage },
          timestamp: 50
        })
      ],
      suiteMap({
        uid: 'scenario',
        state: 'failed',
        tests: [
          failedTest({
            uid: 'step',
            title: 'Then I should see a flash message',
            callSource: 'steps.ts:31',
            // Cucumber rebuilds the failed step's error from the first line of
            // the error's stack (so the headline gains an `Error:` prefix and
            // loses the diff) but keeps the full matcher output in `.stack`.
            error: {
              name: 'Error',
              message: 'Error: Expect to have text',
              stack: `Error: ${matcherMessage}\n    at World.<anonymous> (/steps.ts:34:3)`
            } as unknown as Error
          })
        ]
      })
    )
    expect(errors).toHaveLength(1)
    expect(errors[0].title).toBe('Expect.toHaveText')
    expect(errors[0].actual).toBe('"Your username is invalid!"')
    expect(errors[0].expected).toBe(
      'StringContaining "You logged into a secure area!"'
    )
  })

  it('dedupes a Cucumber command failure whose test error only adds an Error: prefix', () => {
    const errors = collectErrors(
      [
        command({
          command: 'click',
          error: {
            name: 'Error',
            message: "Can't call click on element, it wasn't found"
          },
          timestamp: 5
        })
      ],
      suiteMap({
        uid: 'scenario',
        state: 'failed',
        tests: [
          failedTest({
            uid: 'step',
            error: {
              name: 'Error',
              message: "Error: Can't call click on element, it wasn't found"
            }
          })
        ]
      })
    )
    expect(errors).toHaveLength(1)
    // The test row would have been headed by its uid (`step`); the command wins.
    expect(errors[0].title).toBe('click')
  })

  it('keeps a distinct test failure alongside command failures', () => {
    const errors = collectErrors(
      [
        command({
          command: 'click',
          error: { name: 'Error', message: 'click failed' },
          timestamp: 1
        })
      ],
      suiteMap({
        uid: 's',
        state: 'failed',
        tests: [
          failedTest({
            uid: 'a',
            title: 'setup',
            error: { name: 'Error', message: 'hook failed' }
          })
        ]
      })
    )
    expect(errors.map((e) => e.message)).toEqual([
      'click failed',
      'hook failed'
    ])
  })

  it('dedupes failed tests by uid across repeated suite maps', () => {
    const test = failedTest({
      uid: 'dup',
      title: 'flaky',
      error: { name: 'Error', message: 'x' }
    })
    const errors = collectErrors(
      [],
      [
        { s: { uid: 's', state: 'failed', tests: [test] } },
        { s: { uid: 's', state: 'failed', tests: [test] } }
      ]
    )
    expect(errors).toHaveLength(1)
  })

  it('strips ANSI, splits the stack, and pulls Expected/Received from a cucumber message', () => {
    const raw =
      'Expect $(`#flash`) to have text\n\n' +
      'Expected: [32mStringContaining "secure area"[39m\n' +
      'Received: [31m"invalid"[39m\n' +
      '    at World.<anonymous> (/specs/steps.ts:31:20)\n' +
      '    at process.processTicksAndRejections (node:internal:104:5)'
    const [error] = collectErrors(
      [
        command({
          command: 'expect.assertion',
          error: { name: 'Error', message: raw }
        })
      ],
      []
    )
    expect(error.message).toBe('Expect $(`#flash`) to have text')
    expect(error.expected).toBe('StringContaining "secure area"')
    expect(error.actual).toBe('"invalid"')
    expect(error.stack).toContain('at World.<anonymous>')
    expect(error.message).not.toContain('')
    expect(error.message).not.toContain('at World')
  })

  it('pulls Expected/Received from texts that were printed as a diff', () => {
    const [error] = collectErrors(
      [
        command({
          command: 'expect.toHaveText',
          error: {
            name: 'Error',
            message:
              'Expect $(`#flash`) to have text\n\n- Expected  - 1\n+ Received  + 2\n\n- secure area\n+ Your username is invalid!\n+ ×\n    at login.ts:9:3'
          }
        })
      ],
      []
    )
    expect(error).toMatchObject({
      message: 'Expect $(`#flash`) to have text',
      expected: 'secure area',
      actual: 'Your username is invalid!\n×'
    })
  })

  it('reads the diff off a bare `assert` row', () => {
    // Python's `assert` is a statement, not a method, so its rows are named
    // exactly `assert`. Requiring a dotted name dropped their whole
    // Expected/Received block, leaving only the message.
    const [error] = collectErrors(
      [
        command({
          command: 'assert',
          args: ["'/secure' in url"],
          result: { passed: false, expected: '/secure', actual: '/login' },
          error: { name: 'AssertionError', message: '/login' }
        })
      ],
      []
    )
    expect(error.expected).toBe("'/secure'")
    expect(error.actual).toBe("'/login'")
  })

  it('still ignores a non-assertion row that merely has a result', () => {
    const [error] = collectErrors(
      [
        command({
          command: 'assertively_named_command',
          result: { passed: false, expected: 'x', actual: 'y' },
          error: { name: 'Error', message: 'boom' }
        })
      ],
      []
    )
    expect(error.expected).toBeUndefined()
    expect(error.actual).toBeUndefined()
  })

  it('extracts indented Expected/Received and dedents the value', () => {
    const raw =
      'Expect $(`#flash`) to have text\n\n' +
      '                    Expected: StringContaining "secure area"\n' +
      '                    Received: "invalid!\n×"\n' +
      '    at World.<anonymous> (/specs/steps.ts:31:20)'
    const [error] = collectErrors(
      [command({ command: 'getText', error: { name: 'Error', message: raw } })],
      []
    )
    expect(error.message).toBe('Expect $(`#flash`) to have text')
    expect(error.expected).toBe('StringContaining "secure area"')
    expect(error.actual).toBe('"invalid!\n×"')
    expect(error.stack).toContain('at World.<anonymous>')
  })

  it('extracts expected/received from an assertion command', () => {
    const [error] = collectErrors(
      [
        command({
          command: 'assert.strictEqual',
          args: ['Your username is invalid!', 'You logged into a secure area!'],
          error: { name: 'Error', message: 'text mismatch' }
        })
      ],
      []
    )
    // Raw values are printed once, here, so the renderer never formats them.
    expect(error.actual).toBe("'Your username is invalid!'")
    expect(error.expected).toBe("'You logged into a secure area!'")
  })

  it("reads a matcher's values off its message, not its expected value and options", () => {
    const failed = (message: string) =>
      collectErrors(
        [
          command({
            command: 'expect.toHaveText',
            args: ['Nope', { wait: 500 }],
            error: { name: 'Error', message }
          })
        ],
        []
      )[0]
    expect(
      failed(
        'Expect $(`h3`) to have text\n\nExpected: "Nope"\nReceived: "Checkboxes"'
      )
    ).toMatchObject({ expected: '"Nope"', actual: '"Checkboxes"' })
    expect(failed('element not found')).toMatchObject({
      expected: undefined,
      actual: undefined
    })
  })

  it('extracts expected/received from a failed-test matcher error', () => {
    const [error] = collectErrors(
      [],
      suiteMap({
        uid: 's',
        state: 'failed',
        tests: [
          failedTest({
            uid: 'a',
            title: 'the scenario',
            error: {
              name: 'Error',
              message: 'mismatch',
              expected: 42,
              actual: 7
            } as unknown as Error
          })
        ]
      })
    )
    expect(error.expected).toBe('42')
    expect(error.actual).toBe('7')
  })

  it('places command errors before test errors', () => {
    const errors = collectErrors(
      [
        command({
          command: 'click',
          error: { name: 'Error', message: 'cmd' },
          timestamp: 999
        })
      ],
      suiteMap({
        uid: 's',
        state: 'failed',
        tests: [
          failedTest({ uid: 'a', error: { name: 'Error', message: 'test' } })
        ]
      })
    )
    expect(errors.map((e) => e.message)).toEqual(['cmd', 'test'])
  })
  it('leaves out a failed poll under a wait that passed, and keeps it under a wait that timed out', () => {
    const poll = (parentId: number) =>
      command({
        command: 'getText',
        id: 2,
        parentId,
        timestamp: 20,
        error: { name: 'Error', message: 'no such element' }
      })
    const passed = command({ command: 'waitUntil', id: 1, result: true })
    expect(collectErrors([passed, poll(1)], [])).toEqual([])

    const timedOut = command({
      command: 'waitUntil',
      id: 1,
      timestamp: 30,
      error: { name: 'Error', message: 'timed out' }
    })
    expect(
      collectErrors([timedOut, poll(1)], []).map((e) => e.message)
    ).toEqual(['no such element', 'timed out'])

    // One for that element says itself what was not found.
    const selector = '#late'
    expect(
      collectErrors(
        [
          { ...timedOut, selector },
          { ...poll(1), selector }
        ],
        []
      ).map((e) => e.message)
    ).toEqual(['timed out'])
  })
})
