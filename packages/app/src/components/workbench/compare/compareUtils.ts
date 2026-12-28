import type { CommandLog } from '@wdio/devtools-shared'

import { stripAnsi } from '../console-filter.js'

export interface ComparePairedStep {
  index: number
  baseline?: CommandLog
  latest?: CommandLog
  divergent: boolean
}

export type DivergenceKind =
  'none' | 'commandName' | 'args' | 'error' | 'missing'

/** Pair commands by index. Once a real divergence is detected the fork bit
 *  sticks — downstream rows are also marked divergent. */
export function pairSteps(
  baseline: CommandLog[] = [],
  latest: CommandLog[] = []
): ComparePairedStep[] {
  const len = Math.max(baseline.length, latest.length)
  const out: ComparePairedStep[] = []
  let forked = false
  for (let i = 0; i < len; i++) {
    const b = baseline[i]
    const l = latest[i]
    const divergent = forked || !commandsEqual(b, l)
    if (divergent) {
      forked = true
    }
    out.push({ index: i, baseline: b, latest: l, divergent })
  }
  return out
}

export function commandsEqual(
  a: CommandLog | undefined,
  b: CommandLog | undefined
): boolean {
  if (!a || !b) {
    return false
  }
  if (a.command !== b.command) {
    return false
  }
  if (!sameArgs(a, b)) {
    return false
  }
  // Skip `result` comparison: W3C element refs get a fresh id each session.
  return errorText(a.error) === errorText(b.error)
}

/** Message → name → `String()`, mirroring the Errors panel's chain. A
 *  message-less error must not fall straight through to `[object Object]`:
 *  that equalises two genuinely different errors, so the divergence they
 *  represent never surfaces. */
export function errorText(error: CommandLog['error']): string {
  if (!error) {
    return ''
  }
  return error.message?.trim() || error.name?.trim() || String(error)
}

export function classifyDivergence(
  a: CommandLog | undefined,
  b: CommandLog | undefined
): DivergenceKind {
  if (!a || !b) {
    return a || b ? 'missing' : 'none'
  }
  if (a.command !== b.command) {
    return 'commandName'
  }
  if (!sameArgs(a, b)) {
    return 'args'
  }
  if (errorText(a.error) !== errorText(b.error)) {
    return 'error'
  }
  return 'none'
}

export function firstDivergentIndex(pairs: ComparePairedStep[]): number {
  return pairs.findIndex((p) => p.divergent)
}

const MAX_JSON_LEN = 500

export function safeJson(value: unknown): string {
  try {
    const s = JSON.stringify(value)
    if (!s) {
      return String(value)
    }
    return s.length > MAX_JSON_LEN ? s.slice(0, MAX_JSON_LEN) + '…' : s
  } catch {
    return String(value)
  }
}

/** Strip ANSI escapes and collapse blank-line runs so the error banner
 *  doesn't grow tall from formatting whitespace. */
export function cleanErrorMessage(msg: string): string {
  return stripAnsi(msg)
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Single spaces, not `\s+`: the step text is whitespace-normalised before it is
// matched, which keeps every quantifier out of the optional groups.
const STEP_VERB_RE =
  /^(?:I should see|should see|should have|should be|should contain|should equal|should match|see|have|equals?|matches?|contains?) (?:a )?(?:flash message saying |text |message saying |message |value )?(.+)$/i

/** Best-effort extraction of the expected value from a Cucumber step title
 *  (strip the keyword + common verb phrase, return the parameterized tail). */
export function extractExpectedFromStepText(
  stepText: string
): string | undefined {
  if (!stepText) {
    return undefined
  }
  const stripped = stepText
    .replace(/^\d+:\s*/, '')
    .replace(/^(Given|When|Then|And|But)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  const m = stripped.match(STEP_VERB_RE)
  if (m && m[1]) {
    return m[1].trim()
  }
  return stripped || undefined
}

/** The key of an element's id in what a WebDriver command sends and receives. */
const ELEMENT_KEY = 'element-6066-11e4-a52e-4f735466cecf'

/** selenium-python's printed form of an element handed to a script. */
const PRINTED_ELEMENT =
  /^<[\w.]{1,80}WebElement \(session="[^"]*", element="[^"]*"\)>$/

const isPrintedElement = (value: unknown): boolean =>
  typeof value === 'string' && PRINTED_ELEMENT.test(value)

/** What a step was called with, apart from the ids of the elements it was called on, which are new in every session. */
function stableArgs({ command, args }: CommandLog): string {
  // Selenium's own element commands, such as `clickElement`, name theirs `id`.
  const isId = (key: string) =>
    key === ELEMENT_KEY || (key === 'id' && /element/i.test(command))
  try {
    return JSON.stringify(args, (key, value) =>
      isId(key) || isPrintedElement(value)
        ? 'element'
        : sortedReplacer(key, value)
    )
  } catch {
    return String(args)
  }
}

/** Whether both were called with the same, on elements found the same way where both runs recorded how. */
const sameArgs = (a: CommandLog, b: CommandLog): boolean =>
  stableArgs(a) === stableArgs(b) &&
  (!a.selector || !b.selector || a.selector === b.selector)

function sortedReplacer(_key: string, value: unknown) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const sorted: Record<string, unknown> = {}
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = (value as Record<string, unknown>)[k]
    }
    return sorted
  }
  return value
}
