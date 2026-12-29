// Assertion capture wiring for the WDIO worker: node:assert patching, the jest
// `expect` a spec reaches, the row of a failed `expect` on a plain value that
// wrapper did not see, and marking the failing action otherwise.

import logger from '@wdio/logger'
import {
  captureExpect,
  captureGlobalExpect,
  capturedAssertToCommandLog,
  getCallSourceFromStack,
  matcherAssertionToCommandLog,
  patchNodeAssert,
  resolveAssertTargetFromArgs,
  stripAnsi,
  type AssertionSink,
  type CapturedAssert
} from '@wdio/devtools-core'
import {
  observesPage,
  type CommandLog,
  type SerializedError
} from '@wdio/devtools-shared'
import { browserMessageOf } from './command-error.js'
import type { SessionCapturer } from './session.js'
import type { ServiceOptions } from './types.js'

const log = logger('@wdio/devtools-service:assert-capture')

/**
 * The WDIO element/browser query commands an expect-webdriverio matcher issues
 * to read the value it asserts on (`toHaveText`→`getText`, `toExist`→
 * `isExisting`, …). The matcher's read is captured as a normal command; on
 * `afterAssertion` the synthesized `expect.*` row is coalesced into it (it
 * already carries the correct callSource, screenshot, and timeline position),
 * so only one row remains — no timing/stack heuristics. Not exhaustive: an
 * unlisted matcher just leaves its read visible plus the assertion row.
 */
const MATCHER_READ_COMMANDS = new Set([
  'getText',
  'getHTML',
  'isExisting',
  'isDisplayed',
  'isDisplayedInViewport',
  'getValue',
  'getAttribute',
  'getProperty',
  'getComputedRole',
  'getComputedLabel',
  'isEnabled',
  'isClickable',
  'isSelected',
  'isFocused',
  'getSize',
  'getLocation',
  'getCSSProperty',
  'getTagName',
  'getUrl',
  'getTitle'
])

/** True when a command is a matcher's value-read (see MATCHER_READ_COMMANDS). */
export function isMatcherReadCommand(command: string): boolean {
  return MATCHER_READ_COMMANDS.has(command)
}

/**
 * Patch node:assert so every tracked assertion lands in the session capturer
 * as a command, naming the element whose read produced the asserted value
 * (fed by `SessionCapturer.afterCommand`). Getters are read at capture time — the capturer instance is
 * replaced in `before()` and the test UID changes per test.
 */
export function wireAssertCapture(
  getCapturer: () => SessionCapturer,
  getTestUid: () => string | undefined
): void {
  patchNodeAssert(
    (cmd) =>
      getCapturer().captureAssertCommand(
        capturedAssertToCommandLog(cmd, getTestUid())
      ),
    (level, message) => log[level](message),
    (args) => resolveAssertTargetFromArgs(args)
  )
}

/** Where `@wdio/globals` keeps what the runner registered; its `expect` export reads `expect` from here on every call. */
interface WdioGlobalsHost {
  expect?: unknown
  _wdioGlobals?: Map<string, unknown>
}

/** The selector a spec's element (`$('#a')`, or the element it resolves to) was found by; undefined for any other value. */
export function specElementSelector(value: unknown): string | undefined {
  if ((typeof value !== 'object' && typeof value !== 'function') || !value) {
    return undefined
  }
  const element = value as { selector?: unknown; waitForExist?: unknown }
  return typeof element.selector === 'string' &&
    typeof element.waitForExist === 'function'
    ? element.selector
    : undefined
}

/**
 * Records each matcher call on the `expect` a spec reaches: the runner's global
 * and the one `import { expect } from '@wdio/globals'` resolves per call from
 * the `_wdioGlobals` registry (also its only home under `injectGlobals: false`).
 * Both are expect-webdriverio's, which is jest's `expect`. An element matcher's
 * row stays the assertion hooks' (`claimMatcherCall`); Jasmine's hybrid `expect`
 * is not jest's and stays as it is. Idempotent, so it is re-run per test in case
 * the runner registered `expect` again.
 */
export function captureSpecExpect(sink: AssertionSink): void {
  // The runner's globals are not on globalThis's type.
  const host = globalThis as unknown as WdioGlobalsHost
  const resolveTarget = (args: unknown[]) =>
    resolveAssertTargetFromArgs(args, specElementSelector)
  const registered = host._wdioGlobals?.get('expect')
  if (registered !== undefined) {
    const captured = captureExpect(registered, sink, resolveTarget)
    host._wdioGlobals?.set('expect', captured)
    // One wrapper for both, so a call is never recorded twice.
    if (host.expect === registered) {
      host.expect = captured
      return
    }
  }
  captureGlobalExpect(sink, resolveTarget)
}

/**
 * Normalize a framework failure into a SerializedError. Cucumber hands a plain
 * message string (@wdio/cucumber-framework getResultObject → world.result.message);
 * Mocha/Jasmine hand an Error object. Returns undefined when there's nothing to
 * show, or when the failure was already captured as its own command: a
 * node:assert AssertionError (via the patcher) or an expect-webdriverio matcher
 * error (via afterAssertion — it carries `matcherResult`). Skipping those keeps
 * `failLastAction` from double-marking a passing command. ANSI is stripped.
 */
export function toCommandError(error: unknown): SerializedError | undefined {
  if (!error) {
    return undefined
  }
  if (typeof error === 'string') {
    const message = browserMessageOf(stripAnsi(error).trim())
    return message ? { name: 'Error', message } : undefined
  }
  if (typeof error !== 'object') {
    return undefined
  }
  const err = error as {
    name?: string
    message?: string
    stack?: string
    matcherResult?: unknown
  }
  if (err.name === 'AssertionError' || err.matcherResult !== undefined) {
    return undefined
  }
  return {
    name: err.name || 'Error',
    message: browserMessageOf(stripAnsi(err.message || String(error))),
    ...(err.stack ? { stack: stripAnsi(err.stack) } : {})
  }
}

/**
 * Mark the action that was running when an expect-webdriverio matcher failed
 * (the assertion isn't its own command, so its query carries the error). No-op
 * when assertion capture is disabled. Mocha calls from afterTest, Cucumber from
 * afterStep.
 */
export function captureExpectFailure(
  capturer: SessionCapturer,
  testUid: string | undefined,
  error: unknown,
  enabled: boolean
): void {
  if (!enabled) {
    return
  }
  const commandError = toCommandError(error)
  if (commandError) {
    capturer.failLastAction(testUid, commandError)
  }
}

/** The subset of expect-webdriverio's afterAssertion hook params we read to
 *  turn a matcher call into a trace command. The matcher passes `{ pass }` at
 *  runtime, but @wdio/types declares `{ result }`, so we accept and read both. */
export interface ExpectAssertion {
  matcherName: string
  expectedValue?: unknown
  result: { pass?: boolean; result?: boolean; message?: () => string }
}

/** `expect.stringContaining(x)` / `objectContaining` etc. are jest asymmetric
 *  matchers — objects carrying a `sample` payload and an `asymmetricMatch`
 *  method. Surface the payload so a row reads `toHaveText("x")` instead of
 *  `toHaveText({"sample":"x"})`; non-matchers pass through unchanged. */
function unwrapAsymmetricMatcher(value: unknown): unknown {
  if (
    value !== null &&
    typeof value === 'object' &&
    'sample' in value &&
    typeof (value as { asymmetricMatch?: unknown }).asymmetricMatch ===
      'function'
  ) {
    return (value as { sample: unknown }).sample
  }
  return value
}

/**
 * Adapt expect-webdriverio's afterAssertion params to the shared matcher
 * converter. Framework-specific extraction only (matcher name, expectedValue →
 * args, the runtime `pass` vs typed `result` flag); the CommandLog shaping
 * lives once in core's `matcherAssertionToCommandLog`. The row's callSource +
 * screenshot come from the matcher's read command it's coalesced into (see
 * `coalesceAssertionIntoLastRead`), not from a stack walk here.
 */
/**
 * Whether the matcher was called through `.not`.
 *
 * It has to be read out of the message, because nothing else carries it:
 * `afterAssertion` is handed `{matcherName, options, result}` and the flag
 * lives on the matcher's own `this`. `result.pass` is the RAW matcher answer —
 * jest's convention is that `pass` describes the positive assertion and the
 * framework inverts it for `.not` — so a passing `.not.toBeDisplayed()` arrives
 * as `pass: false` and was recorded as a failed row in a green test.
 *
 * Both signals are read off the DIFF BLOCK, never the prose. The first line is
 * `Expect ${subject} ${not}to …`, and a subject is user-controlled: a selector
 * or text containing "not to" would otherwise reverse a positive assertion's
 * outcome.
 */
export function assertionWasNegated(
  message: string | undefined,
  /** Whether the user passed an expected value, e.g. `toHaveText('x')`. */
  hasUserExpectedValue: boolean
): boolean {
  if (!message) {
    return false
  }
  const plain = stripAnsi(message)
  // Matchers that take a value label the diff itself when negated.
  if (/^Expected \[not\]/m.test(plain)) {
    return true
  }
  // The `.be` family renders no such label — `enhanceErrorBe` passes
  // `useNotInLabel: false` — and encodes the negation in the expected VALUE
  // instead (`not displayed`). That value is generated from the matcher's own
  // expectation, so it is only trustworthy when the user supplied none:
  // a positive `toHaveText('not foo')` prints the same shape.
  return !hasUserExpectedValue && /^Expected:\s*"?not\s/m.test(plain)
}

/** The message is a thunk that formats a diff; a matcher whose own formatting
 *  throws must not take the assertion row down with it. */
function readMessage(message?: () => string): string | undefined {
  try {
    return message?.()
  } catch {
    return undefined
  }
}

export function expectAssertionToCommandLog(
  params: ExpectAssertion,
  testUid: string | undefined,
  /** The caller already knows the outcome — a matcher that hard-threw is a
   *  failure whatever its message says. Sniffing it for `.not` could invert a
   *  real failure into a passing row carrying no error. */
  outcomeIsDecided = false
): CommandLog {
  const { matcherName, expectedValue, result } = params
  const rawPass = result.pass ?? result.result ?? false
  const negated =
    !outcomeIsDecided &&
    assertionWasNegated(
      readMessage(result.message),
      expectedValue !== undefined
    )
  const rawArgs =
    expectedValue === undefined
      ? []
      : Array.isArray(expectedValue)
        ? expectedValue
        : [expectedValue]
  return matcherAssertionToCommandLog(
    {
      method: matcherName,
      args: rawArgs.map(unwrapAsymmetricMatcher),
      // Inverted for `.not`, so a passing negated matcher is a passing row.
      passed: negated ? !rawPass : rawPass,
      message: result.message
    },
    testUid
  )
}

/** The hint line a Jest-style matcher message starts with: `expect(received).not.toBe(expected)`. */
const MATCHER_HINT =
  /^expect\([^)]*\)((?:\.(?:not|resolves|rejects))*)\.(\w+)\(/

/** The matcher a failed `expect` names in its message, its `.not` included (`not.toBe`), or the one its result carries. */
export function matcherNameOf(
  message: string,
  resultName: unknown
): string | undefined {
  const hint = MATCHER_HINT.exec(stripAnsi(message).trimStart())
  if (hint) {
    return `${hint[1].slice(1)}${hint[1] ? '.' : ''}${hint[2]}`
  }
  return typeof resultName === 'string' ? resultName : undefined
}

/**
 * A failure's message without its stack: an Error's `message`, or the message
 * part of the string Cucumber hands a failed step (`Error: <message>` followed
 * by the stack frames). Undefined when there is none.
 */
export function failureMessageOf(error: unknown): string | undefined {
  if (typeof error === 'string') {
    const text = stripAnsi(error).replace(/^\w*Error:\s*/, '')
    const frames = text.search(/\n\s+at\s/)
    return (frames === -1 ? text : text.slice(0, frames)).trim() || undefined
  }
  const message = (error as { message?: unknown } | null | undefined)?.message
  return typeof message === 'string'
    ? stripAnsi(message).trim() || undefined
    : undefined
}

/**
 * The failing `expect.<matcher>` row for an `expect` on a plain value
 * (`expect(text).toContain('x')`) that `captureSpecExpect` did not see: one a
 * spec imports from `expect-webdriverio` or `expect` directly. Such a matcher
 * is the bundled Jest one, not an expect-webdriverio matcher, so no assertion
 * hook fires either. Its row is placed at the `expect` call, read from the error's
 * stack. Mocha and Jasmine hand the error, carrying `matcherResult`; Cucumber
 * hands it formatted as a string, which counts only when its message starts
 * with the matcher's `expect(received).<matcher>(` hint. Undefined for an error
 * that is not a matcher's.
 */
export function plainMatcherFailureToCommandLog(
  error: unknown,
  testUid: string | undefined
): CommandLog | undefined {
  const message = failureMessageOf(error)
  if (typeof error === 'string') {
    const method = message && matcherNameOf(message, undefined)
    return method
      ? matcherAssertionToCommandLog(
          {
            method,
            args: [],
            passed: false,
            message,
            callSource: getCallSourceFromStack(error).callSource
          },
          testUid
        )
      : undefined
  }
  const { matcherResult, stack } = (error ?? {}) as {
    matcherResult?: { expected?: unknown; name?: unknown }
    stack?: string
  }
  if (!matcherResult || typeof matcherResult !== 'object') {
    return undefined
  }
  const text = message ?? ''
  return matcherAssertionToCommandLog(
    {
      method: matcherNameOf(text, matcherResult.name) ?? 'assertion',
      args: 'expected' in matcherResult ? [matcherResult.expected] : [],
      passed: false,
      message: text,
      callSource: getCallSourceFromStack(stack).callSource
    },
    testUid
  )
}

/** Rows for jest matchers on plain values; off with `captureAssertions: false` or a mode that observes no page. */
export function wireSpecExpect(
  options: Pick<ServiceOptions, 'captureAssertions' | 'mode'>,
  record: (cmd: CapturedAssert) => void
): void {
  const capturing = () =>
    options.captureAssertions !== false && observesPage(options.mode)
  if (capturing()) {
    captureSpecExpect({ record, isActive: capturing })
  }
}
