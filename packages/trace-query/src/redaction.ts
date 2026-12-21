// What a query masks before text leaves the library: credential headers, every value the trace shows was typed into a password field, and what the caller's patterns name.

import {
  assertTitleValue,
  createSecretRedactor,
  isCredentialHeader,
  walkRedaction,
  type TraceLog
} from '@wdio/devtools-shared'
import { REDACTION_CACHE_CHARS } from './constants.js'
import { masked, patternRedactor } from './redact-patterns.js'
import { typedPasswords, type TypedPassword } from './typed-passwords.js'
import type { RedactPatterns } from './types.js'

export interface TraceRedactor {
  /** The text with every typed password, in each form it is captured in, and what the patterns name replaced. */
  text(text: string): string
  /** A copy of the value with credential headers, cookie values and typed passwords replaced; the value itself when nothing changed. Pattern fields are not masked by key here: `returnedValue` runs `text` over the serialized result after. */
  value<T>(value: T): T
  /** Whether a header's value is masked by its name. */
  header(name: string): boolean
}

function listed(items: readonly string[]): string {
  return JSON.stringify(items).slice(1, -1)
}

/** The forms a typed password takes in a trace beyond those shared's redactor derives: one character per element, as Python records it; its parts as a list and joined by commas, as a title and the transcript show a value sent in parts; and the start an assertion's title keeps of a long value, which the writer cut before any redaction ran. */
function capturedForms({ text, parts }: TypedPassword): string[] {
  const titleValue = assertTitleValue(text)
  return [
    text,
    listed([...text]),
    ...(parts ? [listed(parts), parts.join(',')] : []),
    ...(titleValue.endsWith('…') ? [titleValue.slice(1)] : [])
  ]
}

/** The text function remembering what it redacted: a query redacts the same texts again for every page and every cut while it fits a budget. */
function remembered(
  redact: (text: string) => string
): (text: string) => string {
  const cache = new Map<string, string>()
  let cachedChars = 0
  return (text) => {
    const known = cache.get(text)
    if (known !== undefined) {
      return known
    }
    const redacted = redact(text)
    if (cachedChars + text.length > REDACTION_CACHE_CHARS) {
      cache.clear()
      cachedChars = 0
    }
    cache.set(text, redacted)
    cachedChars += text.length
    return redacted
  }
}

/** The redactor for an opened trace: the defaults and the caller's patterns, each found in the text as given and masked together, so neither can hide from the other what it names. Redacted texts are remembered up to REDACTION_CACHE_CHARS. */
export function traceRedactor(
  trace: Pick<TraceLog, 'commands' | 'mutations'>,
  patterns: RedactPatterns = {}
): TraceRedactor {
  const typed = typedPasswords(trace).flatMap(capturedForms)
  const defaults = createSecretRedactor([], { authHeaders: true, typed })!
  const user = patternRedactor(patterns)
  const active = typed.length > 0 || user !== undefined
  const both = (text: string) =>
    masked(text, [...defaults.spans(text), ...(user?.masks(text) ?? [])])
  const text = active ? remembered(both) : both
  return {
    text,
    value: <T>(value: T): T =>
      walkRedaction(value, { text, credentials: true, secrets: active }) as T,
    header: (name) => isCredentialHeader(name) || user?.header(name) === true
  }
}
