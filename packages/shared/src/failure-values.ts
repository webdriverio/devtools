import { collapsedAssertResult, rowFailure } from './command-failure.js'
import { stripAnsi } from './console.js'
import type { CommandLog } from './types.js'

export interface FailureValues {
  expected?: unknown
  actual?: unknown
}

/** An `expect` matcher's arguments are what it expects and its options, never what it read. */
const ASSERTION_COMMAND = /^(assert|verify)(\.|$)/

export function failureMessage(command: CommandLog): string {
  return stripAnsi(rowFailure(command)?.message ?? '')
}

/** The element WebdriverIO's own errors name: `element with selector "#a"`, `Expect $(…) to be displayed`. */
const NAMED_ELEMENT = /element with selector "([^"\n]+)"|\$\(`([^`\n]+)`\) /
/** The lookup WebdriverIO refused for matching several elements: `$("li")`, printed as JSON. */
const REFUSED_LOOKUP = /^strict mode violation: `\$\(("[^\n]+")\)`/m
/** Commands whose arguments name no element: a matcher's hold what it expected, a protocol call's the driver's own id. */
const NO_LOCATOR = /^(expect\.|to[A-Z]|element[A-Z])/

/** The lookup a WebDriver error quotes: `{"method":"link text","selector":"Log out"}`. */
const QUOTED_LOOKUP =
  /\{"method":"([^"\n]{1,40})","selector":"([^\n]{1,2000})"\}/

/** The form `By.id('x')` is sent as. */
const ID_AS_CSS = /^\*?\[id="([\w-]+)"\]$/

function refusedLookup(message: string): string | undefined {
  const printed = REFUSED_LOOKUP.exec(message)?.[1]
  try {
    return printed && JSON.parse(printed)
  } catch {
    return undefined
  }
}

function quotedLookup(message: string): string | undefined {
  const [, method, value] = QUOTED_LOOKUP.exec(message) ?? []
  return !method || /^(css selector|xpath)$/.test(method)
    ? value?.replace(ID_AS_CSS, '#$1')
    : `${method} "${value}"`
}

/** The locator a failed row acted through, from its error first: a row can lack its own, or hold the one before it. */
export function failedLocator(command: CommandLog): string | undefined {
  const message = failureMessage(command)
  const named = NAMED_ELEMENT.exec(message)
  const [first] = command.args
  return (
    named?.[1] ??
    named?.[2] ??
    refusedLookup(message) ??
    command.selector ??
    quotedLookup(message) ??
    (typeof first === 'string' && !NO_LOCATOR.test(command.command)
      ? first
      : undefined)
  )
}

/** With more words after it, "Loading" can start a heading, and the second list are words an app also shows for good, so those need the dots. */
const PLACEHOLDER =
  /^\W*(loading|please wait|fetching)\W*$|^\W*(loading|please wait|fetching|working|processing|updating|saving|pending)\b.*(\.{3}|…)$|^(\.{3}|…|-{1,3}|—)$/i
/** Longer text that starts with such a word is a sentence of the page's own. */
const MAX_PLACEHOLDER_CHARS = 40

/** Text a page shows while it waits for its content. */
export function isPlaceholder(text: string): boolean {
  return text.length <= MAX_PLACEHOLDER_CHARS && PLACEHOLDER.test(text)
}

/** A value as a matcher printed it, read back: JSON, a quoted string, a matcher around one (`StringContaining "x"`, `contains text 'x'`), else the text itself. */
function printedValue(text: string): unknown {
  const trimmed = text.trim()
  const count = /^counts (\d+)$/.exec(trimmed)
  if (count) {
    return Number(count[1])
  }
  const open = trimmed.indexOf("'")
  if (
    open !== -1 &&
    open < trimmed.length - 1 &&
    trimmed.endsWith("'") &&
    /^[a-z ]*$/i.test(trimmed.slice(0, open))
  ) {
    return trimmed.slice(open + 1, -1)
  }
  try {
    return JSON.parse(
      trimmed.replace(/^[A-Z][A-Za-z]+ (?=")/, '').replace(/\n/g, '\\n')
    )
  } catch {
    return trimmed
  }
}

/** Nightwatch's own wording for a value it never read. */
const NOT_A_VALUE = /^(does(n't| not) |error while |element could not|is not )/i
/** What a wait that gave up says of its element; elsewhere the same words are text the page showed. */
const WAITED_IN_VAIN =
  /waiting for element [^\n]{0,2000}" but got: "not (found|visible)"/i

/** The closing quote a printed string has on a later line. */
function openQuote(text: string): string | undefined {
  if (text.replace(/\\./g, '').split('"').length === 2) {
    return '"'
  }
  // An apostrophe inside is not escaped, so only the two ends say.
  return /^\s*'(?!.*'\s*$)/.test(text) ? "'" : undefined
}

function labelledValues(message: string): FailureValues | undefined {
  const lines = message.split('\n')
  const valueAfter = (label: string) => {
    const at = lines.findIndex((line) => line.trimStart().startsWith(label))
    if (at === -1) {
      return undefined
    }
    const first = lines[at].trimStart().slice(label.length)
    const quote = openQuote(first)
    if (!quote) {
      return first
    }
    const rest = lines.slice(at + 1)
    const end = rest.findIndex((line) => line.endsWith(quote))
    return [first, ...rest.slice(0, end + 1)].join('\n')
  }
  const expected = valueAfter('Expected:')
  const received = valueAfter('Received:')
  if (expected === undefined && received === undefined) {
    return undefined
  }
  return {
    ...(expected === undefined ? {} : { expected: printedValue(expected) }),
    ...(received === undefined ? {} : { actual: printedValue(received) })
  }
}

const DIFF_HEAD = /^- Expected {1,4}- \d+\n\+ Received {1,4}\+ \d+\n\n/m
/** A value printed as a structure, or only in part: its lines are not the value. */
const NO_TEXT_DIFF = /^( {2}[A-Z]\w{0,40} [[{]|@@ )/

/** `at fn (file.ts:1:2)`, not a sentence that starts with "at". */
export const STACK_FRAME = /^\s*at\s.*(:\d+\)?|\((<anonymous>|native)\))\s*$/

/** Two texts of several lines are printed as a diff: a line of both with two spaces, one of either with its sign. */
export function diffedTexts(
  message: string
): { head: string; expected: string; actual: string } | undefined {
  const match = DIFF_HEAD.exec(message)
  const diff = match && message.slice(match.index + match[0].length)
  if (!diff || NO_TEXT_DIFF.test(diff)) {
    return undefined
  }
  const lines = diff.split('\n')
  const stack = lines.findIndex((line) => STACK_FRAME.test(line))
  const of = (sign: string) =>
    lines
      .slice(0, stack === -1 ? undefined : stack)
      .filter((line) => !line || line[0] === ' ' || line[0] === sign)
      .map((line) => line.slice(2))
      .join('\n')
      .trim()
  const [expected, actual] = [of('-'), of('+')]
  // Only a space or an empty line differs, which the diff shows and two values do not.
  return expected === actual
    ? undefined
    : { head: message.slice(0, match.index), expected, actual }
}

function diffValues(message: string): FailureValues | undefined {
  const texts = diffedTexts(message)
  return texts && { expected: texts.expected, actual: texts.actual }
}

/** What Nightwatch's one sentence about a failed assertion expected and got, in its own words. */
export function nightwatchSays(
  message: string
): { expected: string; actual?: string } | undefined {
  const match = /expected "([^\n]{0,2000}?)" but got: "([^\n]{0,2000}?)"/.exec(
    message
  )
  if (!match) {
    return undefined
  }
  const [, expected, actual] = match
  const isValue = !NOT_A_VALUE.test(actual) && !WAITED_IN_VAIN.test(message)
  return { expected, ...(isValue ? { actual } : {}) }
}

function nightwatchValues(message: string): FailureValues | undefined {
  const said = nightwatchSays(message)
  return (
    said && {
      expected: printedValue(said.expected),
      ...(said.actual === undefined
        ? {}
        : { actual: printedValue(said.actual) })
    }
  )
}

/** pytest prints a rewritten assert as `assert 4 == 5`, the value the test got first. */
function pytestValues(message: string): FailureValues | undefined {
  const match =
    /^(?:AssertionError: )?assert ([^\n]{1,200}?) == ([^\n]{1,200})$/m.exec(
      message
    )
  return match
    ? { actual: printedValue(match[1]), expected: printedValue(match[2]) }
    : undefined
}

/** What a failed assertion expected and what it got, from the first of its message, its collapsed result or its two arguments that says. */
export function failureValues(command: CommandLog): FailureValues {
  const message = failureMessage(command)
  const printed =
    diffValues(message) ??
    labelledValues(message) ??
    nightwatchValues(message) ??
    pytestValues(message)
  const collapsed = collapsedAssertResult(command.result)
  if (printed) {
    // Of a text it looked for a part in, Nightwatch's message says only that it is not there, and so does a result taken from the message.
    const read = 'actual' in printed ? undefined : collapsed?.actual
    const isWording = (text: string) =>
      NOT_A_VALUE.test(text) && message.includes(text)
    return typeof read === 'string' && !isWording(read)
      ? { ...printed, actual: read }
      : printed
  }
  if (
    collapsed &&
    (collapsed.expected !== undefined || collapsed.actual !== undefined)
  ) {
    return { expected: collapsed.expected, actual: collapsed.actual }
  }
  if (ASSERTION_COMMAND.test(command.command) && command.args.length >= 2) {
    return { actual: command.args[0], expected: command.args[1] }
  }
  return {}
}

/** A matcher's own words for what it received, not text the page showed. */
const ELEMENT_STATE = /^not (displayed|existing)$/
const PRINTED_VALUE = /^\s*(Expected|Received):|^[-+] /

/** The error without the two values it compared: those are the page's text and the test's, and say nothing of the browser. */
export function driverMessage(command: CommandLog): string {
  const message = failureMessage(command)
  const diffed = diffedTexts(message)
  if (diffed) {
    return diffed.head
  }
  const { expected, actual } = failureValues(command)
  if (ELEMENT_STATE.test(String(actual))) {
    return message
  }
  const values = [expected, actual].filter(
    (value): value is string => typeof value === 'string' && value !== ''
  )
  const words = message
    .split('\n')
    .filter(
      (line) =>
        !PRINTED_VALUE.test(line) ||
        !values.some((value) => line.includes(value))
    )
    .join('\n')
  return values
    .flatMap((value) => [`"${value}"`, `'${value}'`, JSON.stringify(value)])
    .reduce((text, printed) => text.split(printed).join('""'), words)
}

const PROBLEM_TEXT =
  /\b(invalid|incorrect|wrong|errors?|failed|failure|denied|unauthori[sz]ed|forbidden|expired|unavailable|try again|not found)\b/i
const NO_PROBLEM = /\b(0|no|without) (errors?|failures?|failed)\b/gi

/** Text in which an app says something went wrong. */
export function isProblemText(text: string): boolean {
  return PROBLEM_TEXT.test(text.replace(NO_PROBLEM, ''))
}

const NEW_PROBLEM =
  /\b(is required|must (be|have|contain|match|not)|please (enter|select|choose|fill|check|correct)|couldn't|could not|unable to|already (exists|taken|in use|registered)|not (allowed|authori[sz]ed)|something went wrong)\b/i

/** Text the page did not show before: words of a refused form count too, which are too common in help text otherwise. */
export function isNewProblemText(text: string): boolean {
  return isProblemText(text) || NEW_PROBLEM.test(text)
}
