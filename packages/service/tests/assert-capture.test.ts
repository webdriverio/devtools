import { describe, it, expect, vi, afterAll } from 'vitest'
import assert from 'node:assert'
import {
  ASSERT_PATCHED_SYMBOL,
  TRACKED_ASSERT_METHODS
} from '@wdio/devtools-core'
import type { CommandLog } from '@wdio/devtools-shared'
import {
  captureExpectFailure,
  expectAssertionToCommandLog,
  toCommandError,
  wireAssertCapture,
  assertionWasNegated,
  matcherNameOf,
  failureMessageOf,
  plainMatcherFailureToCommandLog
} from '../src/assert-capture.js'
import type { SessionCapturer } from '../src/session.js'

describe('toCommandError', () => {
  it('normalizes a plain Error object (ANSI stripped)', () => {
    // Matcher errors are skipped now (afterAssertion owns them); a plain
    // thrown Error still routes through failLastAction, so test that path.
    const error = new Error('[31msomething broke[39m')
    expect(toCommandError(error)).toMatchObject({
      name: 'Error',
      message: 'something broke'
    })
  })

  it('wraps a Cucumber string message, stripping ANSI', () => {
    const raw = 'Expect to have text\n\nExpected: [32m"a"[39m'
    expect(toCommandError(raw)).toEqual({
      name: 'Error',
      message: 'Expect to have text\n\nExpected: "a"'
    })
  })

  it('returns undefined for self-captured errors (AssertionError / matcher), empties and non-errors', () => {
    const assertionError = Object.assign(new Error('a !== b'), {
      name: 'AssertionError'
    })
    expect(toCommandError(assertionError)).toBeUndefined()
    // expect-webdriverio matcher errors carry matcherResult and are already
    // captured by afterAssertion — must not double-mark via failLastAction.
    const matcherError = Object.assign(new Error('expected a to be b'), {
      matcherResult: { pass: false }
    })
    expect(toCommandError(matcherError)).toBeUndefined()
    expect(toCommandError('   ')).toBeUndefined()
    expect(toCommandError(undefined)).toBeUndefined()
    expect(toCommandError(42)).toBeUndefined()
  })
})

describe('captureExpectFailure', () => {
  function fakeCapturer() {
    return {
      failLastAction: vi.fn().mockReturnValue(true)
    } as unknown as SessionCapturer & {
      failLastAction: ReturnType<typeof vi.fn>
    }
  }

  it('marks the last action with the normalized error', () => {
    const capturer = fakeCapturer()
    captureExpectFailure(capturer, 'test-1', 'boom', true)
    expect(capturer.failLastAction).toHaveBeenCalledWith('test-1', {
      name: 'Error',
      message: 'boom'
    })
  })

  it('is a no-op when disabled or when there is no error', () => {
    const capturer = fakeCapturer()
    captureExpectFailure(capturer, 'test-1', 'boom', false)
    captureExpectFailure(capturer, 'test-1', undefined, true)
    expect(capturer.failLastAction).not.toHaveBeenCalled()
  })

  it('does not mark an action for a self-captured matcher error', () => {
    const capturer = fakeCapturer()
    // A failing expect-webdriverio matcher (carries matcherResult) is already
    // its own command via afterAssertion — failLastAction must stay off it.
    const matcherError = Object.assign(new Error('expected'), {
      matcherResult: { pass: false }
    })
    captureExpectFailure(capturer, 'test-1', matcherError, true)
    expect(capturer.failLastAction).not.toHaveBeenCalled()
  })
})

describe('wireAssertCapture', () => {
  // Snapshot real methods so the process-wide patch is undone after this file.
  const ASSERT_MUT = assert as unknown as Record<string | symbol, unknown>
  const originals: Record<string, unknown> = {}
  for (const method of TRACKED_ASSERT_METHODS) {
    originals[method] = ASSERT_MUT[method]
  }
  afterAll(() => {
    delete ASSERT_MUT[ASSERT_PATCHED_SYMBOL]
    for (const method of TRACKED_ASSERT_METHODS) {
      ASSERT_MUT[method] = originals[method]
    }
  })

  it('routes patched asserts into the capturer with the current test uid', () => {
    const entries: CommandLog[] = []
    const live: { capturer?: SessionCapturer; uid?: string } = {}
    wireAssertCapture(
      () => live.capturer as SessionCapturer,
      () => live.uid
    )

    // Fake narrowed to the single method the wiring uses.
    live.capturer = {
      captureAssertCommand: (entry: CommandLog) => entries.push(entry)
    } as unknown as SessionCapturer
    live.uid = 'uid-1'
    assert.equal(1, 1)
    expect(entries[0]).toMatchObject({
      command: 'assert.equal',
      args: [1, 1],
      result: 'passed',
      testUid: 'uid-1'
    })

    live.uid = 'uid-2'
    expect(() => assert.strictEqual('a', 'b')).toThrow()
    const failed = entries[1]
    expect(failed.command).toBe('assert.strictEqual')
    expect(failed.result).toMatchObject({ passed: false })
    expect(failed.testUid).toBe('uid-2')
    expect(failed.error).toMatchObject({ name: 'AssertionError' })
  })

  it('is a no-op wiring when invoked twice (per-process patch guard)', () => {
    const spy = vi.fn()
    wireAssertCapture(
      () => ({ captureAssertCommand: spy }) as unknown as SessionCapturer,
      () => undefined
    )
    assert.ok(true)
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('expectAssertionToCommandLog', () => {
  it('captures a passing matcher as an expect.<matcher> command', () => {
    const entry = expectAssertionToCommandLog(
      {
        matcherName: 'toHaveTitle',
        expectedValue: 'The Internet',
        result: { pass: true, message: () => 'ok' }
      },
      'uid-1'
    )
    expect(entry).toMatchObject({
      command: 'expect.toHaveTitle',
      args: ['The Internet'],
      result: 'passed',
      testUid: 'uid-1'
    })
    expect(entry.error).toBeUndefined()
  })

  it('unwraps a jest asymmetric matcher (stringContaining) to its payload', () => {
    const entry = expectAssertionToCommandLog(
      {
        matcherName: 'toHaveText',
        // expect.stringContaining('You logged in') shape.
        expectedValue: {
          sample: 'You logged in',
          asymmetricMatch: () => true
        },
        result: { pass: true, message: () => 'ok' }
      },
      'uid-2'
    )
    // Label reads toHaveText("You logged in"), not toHaveText({"sample":…}).
    expect(entry.args).toEqual(['You logged in'])
  })

  it('captures a failing matcher with its ANSI-stripped message as the error', () => {
    const entry = expectAssertionToCommandLog(
      {
        matcherName: 'toHaveText',
        expectedValue: 'foo',
        result: { pass: false, message: () => '[31mexpected foo[39m' }
      },
      undefined
    )
    expect(entry.result).toBeUndefined()
    expect(entry.error).toMatchObject({ message: 'expected foo' })
  })

  it('spreads an array expectedValue and reads the typed `result` flag', () => {
    // @wdio/types declares the pass flag on `result`, not `pass` — read both.
    const entry = expectAssertionToCommandLog(
      {
        matcherName: 'toHaveAttribute',
        expectedValue: ['href', '/x'],
        result: { result: true }
      },
      undefined
    )
    expect(entry).toMatchObject({
      command: 'expect.toHaveAttribute',
      args: ['href', '/x'],
      result: 'passed'
    })
  })

  it('treats a matcher with no expectedValue as a no-arg assertion', () => {
    const entry = expectAssertionToCommandLog(
      { matcherName: 'toBeClickable', result: { pass: true } },
      undefined
    )
    expect(entry).toMatchObject({ command: 'expect.toBeClickable', args: [] })
  })
})

// expect-webdriverio hands `afterAssertion` the RAW matcher result: `pass`
// answers the POSITIVE assertion and the framework inverts it for `.not`.
// Nothing in the hook params carries `isNot` — it lives on the matcher's own
// `this` — so a passing `.not.*` arrived as `pass: false`, was recorded as a
// failed row inside a green test, and landed in the Errors tab.

// expect-webdriverio hands `afterAssertion` the RAW matcher result: `pass`
// answers the POSITIVE assertion and the framework inverts it for `.not`.
// Nothing in the hook params carries `isNot`, so every passing `.not.*` was
// recorded as a failed row inside a green test and landed in the Errors tab.
describe('a negated matcher (.not)', () => {
  // The `.be` family (toBeDisplayed etc.) renders no `[not]` label — it puts
  // the negation in the generated expected VALUE.
  const negatedBe = `Expect $(\`#gone\`) not to be displayed

Expected: "not displayed"
Received: "displayed"`

  const positiveBe = `Expect $(\`#here\`) to be displayed

Expected: "displayed"
Received: "not displayed"`

  // A value matcher labels the diff instead.
  const negatedValue = `Expect $(\`#a\`) not to have text

Expected [not]: "hi"
Received      : "hi"`

  const entryFor = (pass: boolean, message: string, expectedValue?: unknown) =>
    expectAssertionToCommandLog(
      {
        matcherName: 'toBeDisplayed',
        expectedValue,
        result: { pass, message: () => message }
      },
      'test-1'
    )

  it('records a passing .not assertion as passed', () => {
    const entry = entryFor(false, negatedBe)
    expect(entry.command).toBe('expect.not.toBeDisplayed')
    expect(entry.result).toBe('passed')
    expect(entry.error).toBeUndefined()
  })

  it('records a failing .not assertion as failed', () => {
    const entry = entryFor(true, negatedBe)
    expect(entry.command).toBe('expect.not.toBeDisplayed')
    expect(entry.error).toBeDefined()
  })

  it('leaves a positive matcher alone in both directions', () => {
    const passed = entryFor(true, positiveBe)
    const failed = entryFor(false, positiveBe)
    expect(passed.command).toBe('expect.toBeDisplayed')
    expect(passed.result).toBe('passed')
    expect(failed.command).toBe('expect.toBeDisplayed')
    expect(failed.error).toBeDefined()
  })

  it('reads the [not] label a value matcher writes', () => {
    const entry = entryFor(false, negatedValue, 'hi')
    expect(entry.command).toBe('expect.not.toBeDisplayed')
    expect(entry.result).toBe('passed')
  })
})

describe('assertionWasNegated', () => {
  it('reads the diff label, not the prose', () => {
    expect(assertionWasNegated('Expected [not]: true', true)).toBe(true)
    expect(assertionWasNegated('Expected: "not displayed"', false)).toBe(true)
  })

  // The subject is user-controlled and is interpolated into the first line, so
  // scanning the prose let a selector reverse a positive assertion's outcome.
  it('is not fooled by a subject containing the negation phrase', () => {
    const message = `Expect $(\`.not to be shown\`) to be displayed

Expected: "displayed"
Received: "not displayed"`
    expect(assertionWasNegated(message, false)).toBe(false)
  })

  // `toHaveText('not foo')` prints the same shape as a negated `.be` matcher,
  // so the generated-value signal is only trusted when the user supplied none.
  it('is not fooled by a user expected value that begins with "not"', () => {
    const message = `Expect $(\`#a\`) to have text

Expected: "not foo"
Received: "foo"`
    expect(assertionWasNegated(message, true)).toBe(false)
  })

  it('answers false for an empty message', () => {
    expect(assertionWasNegated(undefined, false)).toBe(false)
  })
})

describe('matcherNameOf', () => {
  it('reads the matcher from the hint line, its modifiers included', () => {
    expect(
      matcherNameOf(
        'expect(received).toContain(expected) // indexOf',
        undefined
      )
    ).toBe('toContain')
    expect(
      matcherNameOf('expect(received).not.toBe(expected) // Object.is', 'toBe')
    ).toBe('not.toBe')
    expect(
      matcherNameOf('expect(received).resolves.toEqual(expected)', undefined)
    ).toBe('resolves.toEqual')
    expect(matcherNameOf('expect(received).toBeFalsy()', undefined)).toBe(
      'toBeFalsy'
    )
  })

  it('reads through the colours of a terminal message', () => {
    expect(
      matcherNameOf(
        '\u001b[2mexpect(\u001b[22m\u001b[31mreceived\u001b[39m\u001b[2m).\u001b[22mtoBe\u001b[2m(\u001b[22m',
        undefined
      )
    ).toBe('toBe')
  })

  it("falls back to the result's name, then to none", () => {
    expect(matcherNameOf('values differ', 'toEqual')).toBe('toEqual')
    expect(matcherNameOf('values differ', undefined)).toBeUndefined()
  })
})

/** What WDIO's Cucumber adapter hands afterStep for a failed `expect(text).toContain('never')`: Cucumber's formatted error, message then frames. */
const CUCUMBER_MATCHER_FAILURE = [
  'Error: expect(received).toContain(expected) // indexOf',
  '',
  'Expected substring: "never"',
  'Received string:    "some text"',
  '    at World.<anonymous> (/project/features/steps.ts:14:7)'
].join('\n')

describe('failureMessageOf', () => {
  it("is an error's message", () => {
    expect(failureMessageOf(new Error('values differ'))).toBe('values differ')
  })

  it("is the message part of Cucumber's formatted string, without its name or frames", () => {
    expect(failureMessageOf(CUCUMBER_MATCHER_FAILURE)).toBe(
      'expect(received).toContain(expected) // indexOf\n\nExpected substring: "never"\nReceived string:    "some text"'
    )
  })

  it('is undefined when there is no message', () => {
    expect(failureMessageOf(undefined)).toBeUndefined()
    expect(failureMessageOf('')).toBeUndefined()
    expect(failureMessageOf({})).toBeUndefined()
  })
})

describe('plainMatcherFailureToCommandLog', () => {
  const failure = (matcherResult: object, message: string) =>
    Object.assign(new Error(message), {
      matcherResult,
      stack: `Error: ${message}\n    at Context.<anonymous> (/project/specs/a.e2e.ts:12:7)`
    })

  it("is a failing expect row with the matcher's expected value, at the expect call", () => {
    const entry = plainMatcherFailureToCommandLog(
      failure(
        { pass: false, name: 'toBe', expected: 2, actual: 1 },
        'expect(received).toBe(expected) // Object.is equality'
      ),
      'test-1'
    )

    expect(entry).toMatchObject({
      command: 'expect.toBe',
      args: [2],
      callSource: '/project/specs/a.e2e.ts:12',
      testUid: 'test-1'
    })
    expect(entry?.error?.message).toBe(
      'expect(received).toBe(expected) // Object.is equality'
    )
  })

  it('names an unrecognised matcher message an assertion', () => {
    expect(
      plainMatcherFailureToCommandLog(
        failure({ pass: false }, 'values differ'),
        undefined
      )?.command
    ).toBe('expect.assertion')
  })

  it("reads Cucumber's string form of a matcher failure, which carries no matcherResult", () => {
    const entry = plainMatcherFailureToCommandLog(
      CUCUMBER_MATCHER_FAILURE,
      'test-1'
    )

    expect(entry).toMatchObject({
      command: 'expect.toContain',
      args: [],
      callSource: '/project/features/steps.ts:14',
      testUid: 'test-1'
    })
    expect(entry?.error?.message).toBe(
      'expect(received).toContain(expected) // indexOf\n\nExpected substring: "never"\nReceived string:    "some text"'
    )
  })

  it('takes no string without the matcher hint as a matcher failure', () => {
    expect(
      plainMatcherFailureToCommandLog(
        'Error: Expect $(`h1`) to have text\n    at World.<anonymous> (/project/features/steps.ts:14:7)',
        undefined
      )
    ).toBeUndefined()
  })

  it('is undefined for an error that is not a matcher failure', () => {
    expect(
      plainMatcherFailureToCommandLog(new Error('boom'), undefined)
    ).toBeUndefined()
    expect(plainMatcherFailureToCommandLog('boom', undefined)).toBeUndefined()
    expect(
      plainMatcherFailureToCommandLog(undefined, undefined)
    ).toBeUndefined()
  })
})

describe('specElementSelector', () => {
  it("names a spec element's selector and nothing else", async () => {
    const { specElementSelector } = await import('../src/assert-capture.js')
    expect(
      specElementSelector({ selector: '#a', waitForExist: () => true })
    ).toBe('#a')
    expect(specElementSelector({ selector: '#a' })).toBeUndefined()
    expect(specElementSelector('#a')).toBeUndefined()
    expect(specElementSelector(null)).toBeUndefined()
  })
})
