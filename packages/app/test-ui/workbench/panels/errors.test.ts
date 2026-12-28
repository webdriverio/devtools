import { noteWorker, type CommandLog } from '@wdio/devtools-shared'

import {
  commandContext,
  consoleLogContext,
  networkRequestContext,
  suiteContext
} from '@/controller/context.js'
import type { SuiteStatsFragment } from '@/controller/types.js'
import '@components/workbench/errors.js'
import type { DevtoolsCopyButton } from '@components/copy-button.js'
import type { DevtoolsErrors } from '@components/workbench/errors.js'
import type { DevtoolsFailureCause } from '@components/workbench/errors/failure-cause.js'
import { collectErrors } from '@components/workbench/errors/collect.js'

import { actionText } from '@components/workbench/actionItems/target.js'
import { mount, mountWithContext, settle } from '../../support/mount.js'
import { commandLog } from '../../support/builders.js'
import { shadow, shadowAll, text, texts } from '../../support/queries.js'
import {
  ASSERT_ACTUAL,
  ASSERT_CALL_SOURCE,
  ASSERT_EXPECTED,
  CLICK_CALL_SOURCE,
  CLICK_MESSAGE,
  HOOK_MESSAGE,
  MATCHER_CALL_SOURCE,
  MATCHER_EXPECTED,
  MATCHER_HEADLINE,
  MATCHER_RECEIVED,
  RUN_START,
  SPEC_FILE,
  STACK_FRAMES,
  capturedError,
  consoleLog,
  loginErrors,
  networkRequest,
  suiteFragment,
  suiteRegistry,
  testError,
  testFragment
} from './fixtures.js'

const PANEL = 'wdio-devtools-errors'
const ENTRY = '.error-entry'
const LOC = '.error-loc'
const TITLE = '.error-title'
const MESSAGE = '.error-message'
const DIFF = '.error-diff'
const DIFF_LABEL = '.error-diff .label'
const RECEIVED = '.error-diff .received'
const EXPECTED = '.error-diff .expected'
const STACK = '.error-stack'
const STACK_BODY = '.error-stack pre'
const STACK_SUMMARY = '.error-stack summary'
const EMPTY_STATE = '.empty-state'
const EMPTY_ICON = '.empty-state-icon'

/** `@` plus the last three path segments of a call source, which is all the
 *  anchor shows. Mirrors `errors.ts`'s `shortSource`, which is module-private —
 *  so the anchors below follow the fixture's own call sources rather than
 *  restating its file path and line numbers as literals. A change to how many
 *  segments the panel keeps still fails these. */
const anchor = (callSource: string) =>
  `@${callSource.split(/[\\/]/).slice(-3).join('/')}`

/** Anchor labels of the scenario's failures. */
const ANCHOR = {
  click: anchor(CLICK_CALL_SOURCE),
  matcher: anchor(MATCHER_CALL_SOURCE),
  nativeAssert: anchor(ASSERT_CALL_SOURCE),
  hook: anchor(`${SPEC_FILE}:14:3`)
}

/** `fullTitle` of the fixture run's failed test, which heads its row. */
const HOOK_TEST_TITLE = 'login page logs out again'

async function mountErrors(
  commands: CommandLog[],
  suites: Record<string, SuiteStatsFragment>[] = []
): Promise<DevtoolsErrors> {
  const panel = await mountWithContext<DevtoolsErrors>(PANEL, [
    { context: commandContext, value: commands },
    { context: suiteContext, value: suites }
  ])
  await settle(panel)
  return panel
}

const entries = (panel: DevtoolsErrors) => shadowAll(panel, ENTRY)

/** Raw lines of an element's text — `text()` collapses the newlines a wrapped
 *  message and a stack are made of. */
const lines = (el: Element | null): string[] =>
  (el?.textContent ?? '')
    .trim()
    .split('\n')
    .map((line) => line.trim())

function failingCommand(
  message: string,
  overrides: Partial<CommandLog> = {}
): CommandLog {
  return commandLog({
    command: 'click',
    error: capturedError(message),
    ...overrides
  })
}

/** Every window event the panel can announce. `show-command` is listed because
 *  it is what a clickable row would emit, and rows are read-only apart from their
 *  source anchor. */
const OUTPUT_EVENTS = ['app-source-highlight', 'show-command'] as const

/** What the panel announced on `window` while `act` ran, keyed by event type. */
function recordOutput(act: () => void): Record<string, CustomEvent[]> {
  const seen: Record<string, CustomEvent[]> = Object.fromEntries(
    OUTPUT_EVENTS.map((type) => [type, []])
  )
  const listeners = OUTPUT_EVENTS.map((type) => {
    const listener = (event: Event) => seen[type].push(event as CustomEvent)
    window.addEventListener(type, listener)
    return { type, listener }
  })
  try {
    act()
  } finally {
    for (const { type, listener } of listeners) {
      window.removeEventListener(type, listener)
    }
  }
  return seen
}

const click = () => new MouseEvent('click', { bubbles: true, composed: true })

describe('wdio-devtools-errors', () => {
  describe('error list', () => {
    it('renders one entry per failing command', async () => {
      const panel = await mountErrors(loginErrors.commands)

      expect(entries(panel)).toHaveLength(3)
    })

    it('skips the commands that succeeded', async () => {
      const panel = await mountErrors([loginErrors.navigate])

      expect(entries(panel)).toHaveLength(0)
      expect(text(shadow(panel, EMPTY_STATE))).toBe('✓ No errors')
    })

    it('orders command failures by the time they were captured', async () => {
      const panel = await mountErrors(loginErrors.commands)

      expect(texts(panel, LOC)).toEqual([
        ANCHOR.click,
        ANCHOR.matcher,
        ANCHOR.nativeAssert
      ])
    })

    it('lists the failures a suite reported after the command failures', async () => {
      const panel = await mountErrors(loginErrors.commands, loginErrors.suites)

      expect(entries(panel)).toHaveLength(4)
      expect(texts(panel, LOC)).toEqual([
        ANCHOR.click,
        ANCHOR.matcher,
        ANCHOR.nativeAssert,
        ANCHOR.hook
      ])
    })

    it('renders every error the collector produced, in its order', async () => {
      const panel = await mountErrors(loginErrors.commands, loginErrors.suites)
      const collected = collectErrors(
        loginErrors.commands,
        loginErrors.suites as never
      )

      // The panel renders `collectErrors` output directly, so a row it drops or
      // reorders on its own account shows up here even though the per-field
      // assertions above still pass.
      expect(entries(panel)).toHaveLength(collected.length)
      expect(texts(panel, LOC)).toEqual(
        collected.map((error) => anchor(error.callSource!))
      )
      expect(texts(panel, MESSAGE)).toEqual(
        collected.map((error) => error.message)
      )
    })

    it('ignores a test that carries an error but did not fail', async () => {
      const panel = await mountErrors([], loginErrors.suites)

      // The scenario's passing test carries a retry error; only the failed one
      // becomes a row.
      expect(entries(panel)).toHaveLength(1)
      expect(text(shadow(panel, MESSAGE))).toBe(HOOK_MESSAGE)
    })

    it('walks nested suites for failed tests', async () => {
      const panel = await mountErrors(
        [],
        suiteRegistry(
          suiteFragment('feature', {
            suites: [
              suiteFragment('scenario', {
                tests: [
                  testFragment('deep', { error: testError('nested failure') })
                ]
              })
            ]
          })
        )
      )

      expect(text(shadow(panel, MESSAGE))).toBe('nested failure')
    })

    it('keeps the freshest fragment when the same test uid failed twice', async () => {
      const failed = (message: string) =>
        suiteFragment('login-suite', {
          tests: [testFragment('login-logout', { error: testError(message) })]
        })
      const panel = await mountErrors(
        [],
        [
          ...suiteRegistry(failed('first report')),
          ...suiteRegistry(failed('corrected report'))
        ]
      )

      expect(texts(panel, MESSAGE)).toEqual(['corrected report'])
    })

    it('renders no entry for a failure carrying neither message nor stack', async () => {
      const panel = await mountErrors([
        commandLog({ error: capturedError('', { name: '' }) })
      ])

      expect(entries(panel)).toHaveLength(0)
    })
  })

  describe('row heading', () => {
    it("heads a command failure with the action's display label", async () => {
      const panel = await mountErrors([
        failingCommand('element not interactable', {
          command: 'click',
          title: 'Element.click("#login")'
        })
      ])

      expect(text(shadow(panel, TITLE))).toBe('click #login')
    })

    it('heads a command failure with the command name when it has no label', async () => {
      const panel = await mountErrors([loginErrors.matcher])

      expect(text(shadow(panel, TITLE))).toBe('Expect.toHaveText')
    })

    it("heads a suite-level failure with the failed test's full title", async () => {
      const panel = await mountErrors([], loginErrors.suites)

      expect(text(shadow(panel, TITLE))).toBe(HOOK_TEST_TITLE)
    })

    it('heads every row of a run that failed several ways', async () => {
      const panel = await mountErrors(loginErrors.commands, loginErrors.suites)

      expect(texts(panel, TITLE)).toEqual([
        ...[
          loginErrors.click,
          loginErrors.matcher,
          loginErrors.nativeAssert
        ].map(actionText),
        HOOK_TEST_TITLE
      ])
    })

    it('distinguishes two failures that report the same message', async () => {
      const panel = await mountErrors([
        failingCommand('Timeout of 5000ms exceeded', {
          command: 'waitForDisplayed',
          timestamp: RUN_START
        }),
        failingCommand('Timeout of 5000ms exceeded', {
          command: 'click',
          timestamp: RUN_START + 400
        })
      ])

      expect(texts(panel, MESSAGE)).toEqual([
        'Timeout of 5000ms exceeded',
        'Timeout of 5000ms exceeded'
      ])
      expect(texts(panel, TITLE)).toEqual(['waitForDisplayed', 'click'])
    })
  })

  describe('de-duplication', () => {
    it('drops a failed test that only re-reports a command failure', async () => {
      const panel = await mountErrors(
        [loginErrors.click],
        suiteRegistry(
          suiteFragment('login-suite', {
            tests: [
              testFragment('login-valid', { error: testError(CLICK_MESSAGE) })
            ]
          })
        )
      )

      expect(entries(panel)).toHaveLength(1)
      expect(text(shadow(panel, LOC))).toBe(ANCHOR.click)
    })

    it('drops a failed test whose message only adds the framework Error prefix', async () => {
      const panel = await mountErrors(
        [loginErrors.click],
        suiteRegistry(
          suiteFragment('login-suite', {
            tests: [
              testFragment('login-valid', {
                error: testError(`Error: ${CLICK_MESSAGE}`)
              })
            ]
          })
        )
      )

      expect(entries(panel)).toHaveLength(1)
    })

    it("drops a failed test that echoes a command's assertion values in its stack", async () => {
      const panel = await mountErrors(
        [loginErrors.nativeAssert],
        suiteRegistry(
          suiteFragment('login-suite', {
            tests: [
              testFragment('login-valid', {
                // Reworded headline, so only the expected+actual echo can match.
                error: testError(
                  'Error: assertion failed',
                  `AssertionError: expected '${ASSERT_ACTUAL}' to equal '${ASSERT_EXPECTED}'\n${STACK_FRAMES.join('\n')}`
                )
              })
            ]
          })
        )
      )

      expect(entries(panel)).toHaveLength(1)
      expect(text(shadow(panel, LOC))).toBe(ANCHOR.nativeAssert)
    })

    it('keeps a failed test whose own failure no command reported', async () => {
      const panel = await mountErrors([loginErrors.click], loginErrors.suites)

      expect(texts(panel, MESSAGE)).toEqual([CLICK_MESSAGE, HOOK_MESSAGE])
    })

    it('renders a repeated failure once per command rather than grouping it', async () => {
      const panel = await mountErrors([
        failingCommand('Timeout of 5000ms exceeded', { timestamp: RUN_START }),
        failingCommand('Timeout of 5000ms exceeded', {
          timestamp: RUN_START + 400
        })
      ])

      expect(texts(panel, MESSAGE)).toEqual([
        'Timeout of 5000ms exceeded',
        'Timeout of 5000ms exceeded'
      ])
    })
  })

  describe('assertion diff', () => {
    it("renders a matcher failure's Expected and Received values as a labelled diff", async () => {
      const panel = await mountErrors([loginErrors.matcher])

      expect(texts(panel, DIFF_LABEL)).toEqual(['Actual', 'Expected'])
      // The matcher already printed these values; the panel renders them as-is
      // rather than quoting a second time.
      expect(text(shadow(panel, RECEIVED))).toBe(MATCHER_RECEIVED)
      expect(text(shadow(panel, EXPECTED))).toBe(MATCHER_EXPECTED)
    })

    it('keeps the matcher headline above the values pulled out of it', async () => {
      const panel = await mountErrors([loginErrors.matcher])

      // The headline is the message minus the Expected/Received lines, so it
      // heads the row without repeating what the diff already shows.
      expect(text(shadow(panel, MESSAGE))).toBe(MATCHER_HEADLINE)
      expect(text(shadow(panel, MESSAGE))).not.toContain('Expected:')
    })

    it('reads the values off a collapsed assert result when the command carries one', async () => {
      const panel = await mountErrors([loginErrors.nativeAssert])

      expect(text(shadow(panel, RECEIVED))).toBe(`'${ASSERT_ACTUAL}'`)
      expect(text(shadow(panel, EXPECTED))).toBe(`'${ASSERT_EXPECTED}'`)
    })

    it('falls back to the positional args of an assertion command with no result', async () => {
      const panel = await mountErrors([
        commandLog({
          command: 'verify.equal',
          args: [ASSERT_ACTUAL, ASSERT_EXPECTED],
          error: capturedError('verify.equal failed')
        })
      ])

      expect(text(shadow(panel, RECEIVED))).toBe(`'${ASSERT_ACTUAL}'`)
      expect(text(shadow(panel, EXPECTED))).toBe(`'${ASSERT_EXPECTED}'`)
    })

    it('reads the values off the error itself when nothing else carries them', async () => {
      const panel = await mountErrors([
        commandLog({
          command: 'getTitle',
          args: [],
          error: Object.assign(new Error('title mismatch'), {
            expected: ASSERT_EXPECTED,
            actual: ASSERT_ACTUAL
          })
        })
      ])

      expect(text(shadow(panel, RECEIVED))).toBe(`'${ASSERT_ACTUAL}'`)
      expect(text(shadow(panel, EXPECTED))).toBe(`'${ASSERT_EXPECTED}'`)
    })

    it('renders only the row it has a value for', async () => {
      const panel = await mountErrors([
        commandLog({
          command: 'assert.ok',
          args: [false],
          result: { passed: false, actual: ASSERT_ACTUAL },
          error: capturedError('assert.ok failed')
        })
      ])

      expect(texts(panel, DIFF_LABEL)).toEqual(['Actual'])
      expect(shadowAll(panel, EXPECTED)).toHaveLength(0)
    })

    it('renders no diff for a failure that carried no values', async () => {
      const panel = await mountErrors([loginErrors.click])

      expect(shadowAll(panel, DIFF)).toHaveLength(0)
      expect(text(shadow(panel, MESSAGE))).toBe(CLICK_MESSAGE)
    })

    it('drops the bare-Error headline when the whole message was the diff', async () => {
      const panel = await mountErrors([
        failingCommand(
          `Expected: ${MATCHER_EXPECTED}\nReceived: ${MATCHER_RECEIVED}`,
          { command: 'expect.toHaveText' }
        )
      ])

      // Nothing is left to head the row once the values are pulled out of it,
      // and a lone `Error` above a diff says nothing the diff doesn't. The
      // counterpart — no diff, so `Error` is all the row has — is asserted under
      // "stack".
      expect(shadowAll(panel, MESSAGE)).toHaveLength(0)
      expect(text(shadow(panel, RECEIVED))).toBe(MATCHER_RECEIVED)
      expect(text(shadow(panel, EXPECTED))).toBe(MATCHER_EXPECTED)
      expect(entries(panel)).toHaveLength(1)
    })
  })

  describe('stack', () => {
    it('renders the captured stack in a collapsed Stack section', async () => {
      const panel = await mountErrors([loginErrors.click])

      const details = shadow<HTMLDetailsElement>(panel, STACK)
      expect(text(shadow(panel, STACK_SUMMARY))).toBe('Stack')
      expect(details?.open).toBe(false)
      expect(lines(shadow(panel, STACK_BODY))).toEqual([
        `Error: ${CLICK_MESSAGE}`,
        ...STACK_FRAMES.map((frame) => frame.trim())
      ])
    })

    it('renders no stack section for a failure captured without one', async () => {
      const panel = await mountErrors([loginErrors.nativeAssert])

      expect(shadowAll(panel, STACK)).toHaveLength(0)
      expect(entries(panel)).toHaveLength(1)
    })

    it('splits trailing stack frames off a message that carries its own', async () => {
      const panel = await mountErrors([
        failingCommand(`element not interactable\n${STACK_FRAMES.join('\n')}`)
      ])

      expect(text(shadow(panel, MESSAGE))).toBe('element not interactable')
      expect(lines(shadow(panel, STACK_BODY))).toEqual(
        STACK_FRAMES.map((frame) => frame.trim())
      )
    })

    it('reports a bare Error when the message was only stack frames', async () => {
      const panel = await mountErrors([failingCommand(STACK_FRAMES.join('\n'))])

      expect(text(shadow(panel, MESSAGE))).toBe('Error')
      expect(shadowAll(panel, STACK)).toHaveLength(1)
    })
  })

  describe('message', () => {
    // The `\u001b` prefixes are load-bearing: `stripAnsi` matches `ESC[<n>m`, so
    // a colour code that reached the app without its ESC stays in the row.
    it('strips terminal colour codes from the message', async () => {
      const panel = await mountErrors([
        failingCommand('\u001b[31mTimeout\u001b[39m of 5000ms exceeded')
      ])

      expect(text(shadow(panel, MESSAGE))).toBe('Timeout of 5000ms exceeded')
    })

    it('strips terminal colour codes from the stack', async () => {
      const panel = await mountErrors([
        commandLog({
          error: capturedError('Timeout of 5000ms exceeded', {
            stack: `Error: Timeout\n\u001b[90m${STACK_FRAMES[0]}\u001b[39m`
          })
        })
      ])

      expect(lines(shadow(panel, STACK_BODY))).toEqual([
        'Error: Timeout',
        STACK_FRAMES[0].trim()
      ])
    })

    it('drops the indentation an assertion library adds to a wrapped message', async () => {
      const panel = await mountErrors([
        failingCommand(
          'Timed out waiting for element\n    while polling #flash\n\n    for 5000ms'
        )
      ])

      expect(lines(shadow(panel, MESSAGE))).toEqual([
        'Timed out waiting for element',
        'while polling #flash',
        'for 5000ms'
      ])
    })

    it('falls back to the error name when the failure carried no message', async () => {
      const panel = await mountErrors([
        commandLog({ error: capturedError('', { name: 'AssertionError' }) })
      ])

      expect(text(shadow(panel, MESSAGE))).toBe('AssertionError')
    })
  })

  describe('source anchor', () => {
    it('labels the anchor with the last three segments of the call source', async () => {
      const panel = await mountErrors([loginErrors.matcher])

      expect(text(shadow(panel, LOC))).toBe(ANCHOR.matcher)
      expect(shadow(panel, LOC)?.getAttribute('title')).toBe(
        'Open source at this line'
      )
    })

    it('dispatches app-source-highlight with the full call source when clicked', async () => {
      const panel = await mountErrors([loginErrors.matcher])
      const received: string[] = []
      const listener = (event: Event) =>
        received.push((event as CustomEvent<string>).detail)

      window.addEventListener('app-source-highlight', listener)
      try {
        shadow(panel, LOC)?.dispatchEvent(new MouseEvent('click'))
      } finally {
        window.removeEventListener('app-source-highlight', listener)
      }

      expect(received).toEqual([loginErrors.matcher.callSource])
    })

    it('renders no anchor for a failure captured without a call source', async () => {
      const panel = await mountErrors([
        failingCommand('no call source', { callSource: undefined })
      ])

      expect(shadowAll(panel, LOC)).toHaveLength(0)
      expect(entries(panel)).toHaveLength(1)
    })

    it('dispatches exactly one highlight per click, and nothing else', async () => {
      const panel = await mountErrors([loginErrors.matcher])

      const seen = recordOutput(() => {
        shadow(panel, LOC)?.dispatchEvent(click())
      })

      expect(seen['app-source-highlight']).toHaveLength(1)
      expect(seen['app-source-highlight'][0].detail).toBe(
        loginErrors.matcher.callSource
      )
      // The anchor is the row's only destination: `show-command` would also send
      // the dock to the Log tab, so one click would ask for two.
      expect(seen['show-command']).toHaveLength(0)
    })

    it("anchors a suite-level failure at the test's own call source", async () => {
      const panel = await mountErrors(
        [],
        suiteRegistry(
          suiteFragment('login-suite', {
            tests: [
              testFragment('login-logout', {
                callSource: `${SPEC_FILE}:14:3`,
                error: testError('after hook failed')
              })
            ]
          })
        )
      )

      expect(text(shadow(panel, LOC))).toBe(ANCHOR.hook)
    })
  })

  describe('row interaction', () => {
    it('announces nothing when the row itself is clicked', async () => {
      const panel = await mountErrors([loginErrors.matcher])

      const seen = recordOutput(() => {
        shadow(panel, ENTRY)?.dispatchEvent(click())
        shadow(panel, TITLE)?.dispatchEvent(click())
      })

      // A command failure is the row that could plausibly select its action, and
      // it deliberately doesn't — the anchor is the row's only control.
      expect(seen['show-command']).toHaveLength(0)
      expect(seen['app-source-highlight']).toHaveLength(0)
    })

    it('presents the row as no kind of control', async () => {
      const panel = await mountErrors([loginErrors.matcher])
      const entry = shadow(panel, ENTRY)

      expect(entry?.tagName).toBe('DIV')
      expect(entry?.getAttribute('role')).toBeNull()
      expect(entry?.getAttribute('tabindex')).toBeNull()
      expect(shadowAll(panel, `${ENTRY} button`)).toHaveLength(1)
    })
  })

  // Regression: a request an earlier attempt sent was named as the retry's cause.
  it("explains a retried test's own error by its last attempt only", async () => {
    const causeWith = async (requestAfter: number) => {
      const at = RUN_START + requestAfter
      const panel = await mountWithContext<DevtoolsErrors>(PANEL, [
        {
          context: commandContext,
          value: [10, 210].map((after) =>
            commandLog({
              command: 'click',
              testUid: 'test-1',
              timestamp: RUN_START + after
            })
          )
        },
        {
          context: networkRequestContext,
          value: [
            networkRequest({
              id: 'orders',
              url: 'https://shop.test/orders',
              method: 'POST',
              status: 500,
              timestamp: at,
              startTime: at,
              endTime: at + 20
            })
          ]
        },
        {
          context: suiteContext,
          value: suiteRegistry(
            suiteFragment('suite-1', {
              tests: [
                testFragment('test-1', {
                  retries: 1,
                  error: testError('boom'),
                  start: new Date(RUN_START + 200),
                  end: new Date(RUN_START + 300)
                })
              ]
            })
          )
        }
      ])
      await settle(panel)
      expect(shadowAll(panel, ENTRY)).toHaveLength(1)
      return shadow(panel, 'wdio-devtools-failure-cause')
    }
    expect(await causeWith(50)).toBeNull()
    expect(await causeWith(250)).not.toBeNull()
  })

  // Regression: another worker's failed request was named as this failure's cause.
  describe('in a parallel run', () => {
    const sentBy = <T extends object>(worker: number, row: T): T => {
      noteWorker([row], worker)
      return row
    }
    const failedRequest = (worker: number, path: string) =>
      sentBy(
        worker,
        networkRequest({
          id: path,
          url: `https://shop.test${path}`,
          method: 'POST',
          status: 500,
          timestamp: RUN_START + 50,
          startTime: RUN_START + 50,
          endTime: RUN_START + 80
        })
      )
    const step = (worker: number, title: string, after: number) =>
      sentBy(
        worker,
        commandLog({
          command: 'click',
          title,
          testUid: `test-${worker}`,
          timestamp: RUN_START + after
        })
      )

    it("explains a test's own error by its own worker's rows only", async () => {
      const own = async (rows: CommandLog[]) => {
        const panel = await mountWithContext<DevtoolsErrors>(PANEL, [
          { context: commandContext, value: rows },
          {
            context: networkRequestContext,
            value: [failedRequest(2, '/session')]
          },
          {
            context: suiteContext,
            value: suiteRegistry(
              suiteFragment('suite-1', {
                tests: [
                  testFragment('test-1', {
                    error: testError('boom'),
                    end: new Date(RUN_START + 100)
                  })
                ]
              })
            )
          }
        ])
        await settle(panel)
        expect(shadowAll(panel, ENTRY)).toHaveLength(1)
        return shadow(panel, 'wdio-devtools-failure-cause')
      }
      const other = step(2, 'log in', 20)
      expect(await own([step(1, 'open cart', 10), other])).toBeNull()
      // It ran no command, so nothing says which worker is its own.
      expect(await own([other])).toBeNull()
    })

    it("explains a failure by its own worker's rows only", async () => {
      const failed = sentBy(
        1,
        failingCommand('element not found', {
          testUid: 'test-1',
          timestamp: RUN_START + 100
        })
      )
      const panel = await mountWithContext<DevtoolsErrors>(PANEL, [
        {
          context: commandContext,
          value: [step(1, 'open cart', 10), step(2, 'log in', 20), failed]
        },
        {
          context: networkRequestContext,
          value: [failedRequest(1, '/orders'), failedRequest(2, '/session')]
        },
        {
          context: consoleLogContext,
          value: [
            sentBy(
              2,
              consoleLog({
                type: 'error',
                args: ['session is undefined'],
                source: 'browser',
                timestamp: RUN_START + 60
              })
            )
          ]
        },
        { context: suiteContext, value: [] }
      ])
      await settle(panel)

      const cause = shadow<DevtoolsFailureCause>(
        panel,
        'wdio-devtools-failure-cause'
      )
      const headlines = cause!.clues.map((clue) => clue.headline).join('\n')
      expect(headlines).toContain('/orders')
      expect(headlines).not.toContain('session')

      const prompt = shadow<DevtoolsCopyButton>(
        panel,
        'wdio-devtools-copy-button'
      )!.source!()
      expect(prompt).toContain('open cart')
      expect(prompt).not.toContain('log in')
    })
  })

  describe('empty state', () => {
    it('renders the no-errors state when nothing failed', async () => {
      const panel = await mountErrors([])

      expect(text(shadow(panel, EMPTY_ICON))).toBe('✓')
      expect(text(shadow(panel, EMPTY_STATE))).toBe('✓ No errors')
    })

    it('renders the no-errors state before a provider supplies any data', async () => {
      const panel = await mount<DevtoolsErrors>(PANEL)

      expect(shadowAll(panel, EMPTY_STATE)).toHaveLength(1)
      expect(entries(panel)).toHaveLength(0)
    })

    it('renders no entry while the no-errors state is showing', async () => {
      const panel = await mountErrors([loginErrors.navigate], suiteRegistry())

      expect(entries(panel)).toHaveLength(0)
      expect(shadowAll(panel, EMPTY_STATE)).toHaveLength(1)
    })
  })
})
