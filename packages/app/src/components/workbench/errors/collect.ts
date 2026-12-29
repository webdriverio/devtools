/**
 * Pure error-collection for the workbench Errors tab. Merges failed commands
 * (from `commandContext`) with failed tests (from `suiteContext`) into a single
 * ordered, de-duplicated list. Kept framework-free and side-effect-free so the
 * tab component only has to render what this returns.
 */

import {
  diffedTexts,
  failedStepRow,
  repeatedFailures,
  retriedRows,
  STACK_FRAME,
  stepsFailedOnTheirOwn,
  type CommandLog,
  type TraceActionChild
} from '@wdio/devtools-shared'
import type {
  SuiteStatsFragment,
  TestStatsFragment
} from '../../../controller/types.js'
import { actionText } from '../actionItems/target.js'
import { stripAnsi } from '../console-filter.js'

/** One row in the Errors tab. */
export interface CollectedError {
  /** Failing action/step or test title — the row heading. */
  title: string
  /** Error headline, with any Expected/Received block already split off. */
  message: string
  /** Optional stack, rendered in a collapsed section at the end of the row. */
  stack?: string
  /** `file:line:col` source anchor for the "open source" link. */
  callSource?: string
  /** Command timestamp; orders the command rows. Test rows carry none. */
  timestamp?: number
  /** The failed row, whose surroundings say why it failed; a failed test or suite carries none. */
  command?: CommandLog
  /** The own error of a failed test, or of a trace's failed step, in the shape of a row, so that what was recorded around it can explain it too. */
  asRow?: CommandLog
  /** When the attempt `asRow` failed in began, for a test: what an earlier attempt recorded does not explain it. */
  since?: number
  /** Assertion expected value, rendered as a labelled row when present. */
  expected?: string
  /** Assertion received/actual value, rendered as a labelled row when present. */
  actual?: string
}

// A dotted name (`assert.equal`, `expect.toHaveText`) OR the bare keyword: an
// adapter can only name the row after a method when the assertion IS one.
// Python's `assert` is a statement, so its rows are called exactly `assert`, and
// requiring the dot dropped their Expected/Received block on the floor.
const ASSERTION_COMMAND_RE = /^(expect|assert|verify)(\.|$)/
/** A matcher's args never hold the received value: they are the expected one and the options. */
const MATCHER_RE = /^expect\./

/** Headline used when the whole message body was the Expected/Received block, so
 *  there is nothing left to head the row with. */
export const GENERIC_ERROR_TITLE = 'Error'

/** Display string for a RAW expected/actual value — one this app is printing for
 *  the first time. Strings are quoted so an empty or space-padded value is
 *  visible. Values lifted out of a matcher message must NOT come through here:
 *  the matcher already printed them (`"Secure Area"`), and quoting again renders
 *  `'"Secure Area"'`. Provenance is resolved at the single call site below. */
function displayValue(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined
  }
  if (typeof value === 'string') {
    return `'${value}'`
  }
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

interface AssertedValues {
  actual?: string
  expected?: string
}

/** Actual/expected for an assertion row: a structured `{actual, expected}` result (Nightwatch native asserts), else
 *  what the failure message says, else the positional `[actual, expected]` args of a plain assert. */
function assertionValues(
  command: CommandLog,
  stated: AssertedValues
): AssertedValues {
  if (!ASSERTION_COMMAND_RE.test(command.command)) {
    return stated
  }
  const result = command.result
  if (result && typeof result === 'object') {
    const r = result as { actual?: unknown; expected?: unknown }
    if ('actual' in r || 'expected' in r) {
      return {
        actual: displayValue(r.actual),
        expected: displayValue(r.expected)
      }
    }
  }
  if (
    stated.actual !== undefined ||
    stated.expected !== undefined ||
    command.args.length < 2 ||
    MATCHER_RE.test(command.command)
  ) {
    return stated
  }
  return {
    actual: displayValue(command.args[0]),
    expected: displayValue(command.args[1])
  }
}

interface ReadableError {
  message?: string
  name?: string
  stack?: string
  expected?: unknown
  actual?: unknown
}

/** Split trailing `at …` stack-frame lines off the message body. */
function splitStack(clean: string): { body: string; stack?: string } {
  const lines = clean.split('\n')
  const idx = lines.findIndex((line) => STACK_FRAME.test(line))
  if (idx === -1) {
    return { body: clean.trimEnd() }
  }
  return {
    body: lines.slice(0, idx).join('\n').trimEnd(),
    stack: lines.slice(idx).join('\n').trim()
  }
}

/** Trim each line and drop blanks — assertion libraries indent continuation
 *  lines, which would otherwise show as ragged whitespace. */
function dedent(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
}

/** Pull `Expected:` / `Received:` values out of a matcher body and return the
 *  remaining headline. The labels may be indented (expect-webdriverio pads
 *  them), and `Received:` can span several lines up to the end of the body. */
function extractDiff(body: string): {
  headline: string
  expected?: string
  actual?: string
} {
  const diffed = diffedTexts(body)
  if (diffed) {
    const { head, expected, actual } = diffed
    return { headline: dedent(head), expected, actual }
  }
  const expected = body.match(/^[ \t]*Expected:[ \t]*(.*)$/m)?.[1]?.trim()
  const receivedAt = body.search(/^[ \t]*Received:/m)
  let actual: string | undefined
  let headline = body
  if (receivedAt !== -1) {
    actual = dedent(
      body.slice(receivedAt).replace(/^[ \t]*Received:[ \t]*/, '')
    )
    headline = body.slice(0, receivedAt)
  }
  if (expected !== undefined) {
    headline = headline.replace(/^[ \t]*Expected:[ \t]*.*$/m, '')
  }
  return { headline: dedent(headline), expected, actual }
}

/** Clean, structured view of any error-ish value: ANSI stripped, stack split
 *  off the message, and assertion Expected/Received pulled into fields. */
export function readError(error: unknown):
  | {
      message: string
      stack?: string
      expected?: string
      actual?: string
    }
  | undefined {
  if (!error || typeof error !== 'object') {
    return undefined
  }
  const e = error as ReadableError
  const raw = e.message?.trim() || e.name?.trim() || ''
  if (!raw && !e.stack) {
    return undefined
  }
  const { body, stack } = splitStack(stripAnsi(raw))
  const diff = extractDiff(body)
  return {
    message: diff.headline || GENERIC_ERROR_TITLE,
    stack: e.stack ? stripAnsi(e.stack) : stack,
    expected: diff.expected ?? displayValue(e.expected),
    actual: diff.actual ?? displayValue(e.actual)
  }
}

/** Failed leaf tests across every suite map, deduped by uid (last wins, matching
 *  the sidebar's root-suite dedup so we read the freshest fragment). */
function collectFailedTests(
  suites: Record<string, SuiteStatsFragment>[] | undefined
): TestStatsFragment[] {
  const byUid = new Map<string, TestStatsFragment>()
  const visit = (suite: SuiteStatsFragment) => {
    for (const test of suite.tests ?? []) {
      if (test.state === 'failed') {
        byUid.set(test.uid, test)
      }
    }
    for (const child of suite.suites ?? []) {
      visit(child)
    }
  }
  for (const map of suites ?? []) {
    for (const suite of Object.values(map)) {
      visit(suite)
    }
  }
  return [...byUid.values()]
}

/** Suites carrying their own error: a stopped rerun that cleared their tests. */
function suiteErrors(
  suites: Record<string, SuiteStatsFragment>[] | undefined
): CollectedError[] {
  const byUid = new Map<string, CollectedError>()
  const visit = (suite: SuiteStatsFragment) => {
    const read = readError(suite.error)
    if (read) {
      byUid.set(suite.uid, {
        title: suite.fullTitle || suite.title || suite.uid,
        message: read.message,
        stack: read.stack,
        callSource: suite.callSource
      })
    }
    for (const child of suite.suites ?? []) {
      visit(child)
    }
  }
  for (const map of suites ?? []) {
    for (const suite of Object.values(map)) {
      visit(suite)
    }
  }
  return [...byUid.values()]
}

export function commandErrors(
  commands: CommandLog[] | undefined
): CollectedError[] {
  // A poll a passing wait retried past is no failure of the run.
  const leftOut = new Set([
    ...retriedRows(commands ?? []),
    ...repeatedFailures(commands ?? [])
  ])
  return (commands ?? [])
    .flatMap((command) => {
      const read = leftOut.has(command) ? undefined : readError(command.error)
      if (!read) {
        return []
      }
      const values = assertionValues(command, read)
      return [
        {
          title: actionText(command),
          message: read.message,
          stack: read.stack,
          callSource: command.callSource,
          timestamp: command.timestamp,
          command,
          expected: values.expected ?? read.expected,
          actual: values.actual ?? read.actual
        }
      ]
    })
    .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
}

/** Collapse whitespace and drop a leading `…Error:` name prefix so a failed
 *  test that only re-reports a command failure compares equal despite framework
 *  wrapping: `@wdio/cucumber-framework` rebuilds a failed step's error from the
 *  first line of the error's *stack* (`new Error(stack.split('\n')[0])`), which
 *  prefixes `Error: `, while the command carries the same headline without it. */
function normalizeMessage(message: string): string {
  return message
    .replace(/^[A-Za-z]*Error:\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** True when a command's assertion diff is echoed inside a failed test's raw
 *  text. Cucumber keeps the full matcher output (`Expected:`/`Received:`) in the
 *  step error's stack even when its headline was truncated to the first line, so
 *  matching on both distinctive values catches the duplicate without depending
 *  on the headline wording — which diverges from the command's. */
function isAssertionEcho(
  command: CollectedError,
  test: { message: string; stack?: string }
): boolean {
  if (!command.expected || !command.actual) {
    return false
  }
  const haystack = `${test.message}\n${test.stack ?? ''}`
  return (
    haystack.includes(command.expected) && haystack.includes(command.actual)
  )
}

/** A failed test's own error among its rows. The last one it ran in this attempt says which attempt its rows name, if any, and which scenario a Cucumber step ran in. */
function testRow(
  { uid, start, end, retries }: TestStatsFragment,
  message: string,
  commands: readonly CommandLog[]
): Pick<CollectedError, 'asRow' | 'since'> {
  if (!end) {
    return {}
  }
  const since = start ? new Date(start).getTime() : undefined
  const last = [...commands]
    .reverse()
    .find(
      (row) =>
        (row.testUid === uid || row.stepUid === uid) &&
        row.timestamp >= (since ?? 0)
    )
  const attempt = last ? last.attempt : retries
  const testUid = last?.testUid ?? uid
  return {
    asRow: {
      command: '',
      args: [],
      testUid,
      stepUid: uid,
      ...(attempt === undefined ? {} : { attempt }),
      error: { name: 'Error', message: stripAnsi(message) },
      timestamp: new Date(end).getTime()
    },
    // A step is explained by the steps before it as well.
    ...(since === undefined || testUid !== uid ? {} : { since })
  }
}

/** What a trace's tests and hooks failed with themselves: a zip holds no test state, only the error its step ended with. */
function stepErrors(
  groups: readonly TraceActionChild[],
  commands: readonly CommandLog[]
): CollectedError[] {
  return stepsFailedOnTheirOwn(groups, commands, retriedRows(commands)).flatMap(
    (step) => {
      const read = readError({ message: step.error })
      return read
        ? [{ title: step.title, ...read, asRow: failedStepRow(step) }]
        : []
    }
  )
}

/**
 * Build the Errors-tab list from the live/player contexts.
 *
 * Command failures come first (time-ordered) because they pinpoint the action
 * that failed; a failed test that only echoes a command's failure is dropped so
 * the same failure isn't listed twice (e.g. a Cucumber `Then` fails as both the
 * assertion command and the step). The echo is detected two ways because the
 * frameworks reword the test-level message: a normalized-message match (robust
 * to the `Error:` prefix Cucumber adds), and — for assertions — the command's
 * expected+actual both appearing in the test error's raw text.
 */
export function collectErrors(
  commands: CommandLog[] | undefined,
  suites: Record<string, SuiteStatsFragment>[] | undefined,
  groups: readonly TraceActionChild[] = []
): CollectedError[] {
  const fromCommands = commandErrors(commands)
  const seenMessages = new Set(
    fromCommands.map((e) => normalizeMessage(e.message))
  )

  const fromTests = collectFailedTests(suites).flatMap((test) => {
    const error = test.error ?? test.errors?.[0]
    const read = readError(error)
    if (!read) {
      return []
    }
    if (seenMessages.has(normalizeMessage(read.message))) {
      return []
    }
    if (fromCommands.some((command) => isAssertionEcho(command, read))) {
      return []
    }
    return [
      {
        title: test.fullTitle || test.title || test.uid,
        message: read.message,
        stack: read.stack,
        callSource: test.callSource,
        expected: read.expected,
        actual: read.actual,
        ...testRow(test, error?.message ?? read.message, commands ?? [])
      }
    ]
  })

  return [
    ...fromCommands,
    ...stepErrors(groups, commands ?? []),
    ...fromTests,
    ...suiteErrors(suites)
  ]
}
