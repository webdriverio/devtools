// What a query masks before text leaves the library: credential headers and the credentials they recorded, and every value the trace shows was typed into a password field.

import {
  assertTitleValue,
  createSecretRedactor,
  type TraceLog
} from '@wdio/devtools-shared'
import { REDACTION_CACHE_CHARS } from './constants.js'
import { recordedCredentials } from './recorded-credentials.js'
import { typedPasswords, type TypedPassword } from './typed-passwords.js'

export interface TraceRedactor {
  /** The text with every typed password, in each form it is captured in, replaced. */
  text(text: string): string
  /** A copy of the value with credential headers, cookie values and typed passwords replaced; the value itself when nothing changed. */
  value<T>(value: T): T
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

/** The redactor for an opened trace. A query redacts the same texts again for every page and every cut while it fits a budget, so redacted texts are remembered up to REDACTION_CACHE_CHARS. */
export function traceRedactor(
  trace: Pick<TraceLog, 'commands' | 'mutations'> &
    Partial<Pick<TraceLog, 'networkRequests'>>
): TraceRedactor {
  const typed = [
    ...typedPasswords(trace).flatMap(capturedForms),
    ...recordedCredentials(trace.networkRequests).flatMap((text) =>
      capturedForms({ text })
    )
  ]
  const redactor = createSecretRedactor([], { authHeaders: true, typed })!
  if (typed.length === 0) {
    return { text: (text) => text, value: (value) => redactor.redact(value) }
  }
  const cache = new Map<string, string>()
  let cachedChars = 0
  return {
    text(text) {
      const known = cache.get(text)
      if (known !== undefined) {
        return known
      }
      const redacted = redactor.redactString(text)
      if (cachedChars + text.length > REDACTION_CACHE_CHARS) {
        cache.clear()
        cachedChars = 0
      }
      cache.set(text, redacted)
      cachedChars += text.length
      return redacted
    },
    value: (value) => redactor.redact(value)
  }
}
