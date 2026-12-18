// What a query masks before text leaves the library: credential headers and the credentials they recorded, and every value the trace shows was typed into a password field.

import {
  ASSERT_TITLE_VALUE_MAX,
  assertTitleValue,
  createSecretRedactor,
  MIN_SECRET_LENGTH,
  REDACTED_SECRET,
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

/** The start an assertion's title keeps of a long value, which the writer cut before any redaction ran. */
function titleStart(text: string): string[] {
  const titleValue = assertTitleValue(text)
  return titleValue.endsWith('…') ? [titleValue.slice(1)] : []
}

/** The forms a typed password takes in a trace beyond those shared's redactor derives: one character per element, as Python records it; its parts as a list and joined by commas, as a title and the transcript show a value sent in parts; and its title start. */
function capturedForms({ text, parts }: TypedPassword): string[] {
  return [
    text,
    listed([...text]),
    ...(parts ? [listed(parts), parts.join(',')] : []),
    ...titleStart(text)
  ]
}

/** Every start of each secret, as JSON shows it, that a cut assertion title can end with when the value held the secret after other text. */
function cutStarts(secrets: readonly string[]): Set<string> {
  const starts = new Set<string>()
  for (const secret of secrets) {
    const json = JSON.stringify(secret).slice(1, -1)
    const longest = Math.min(json.length, ASSERT_TITLE_VALUE_MAX)
    for (let end = MIN_SECRET_LENGTH; end <= longest; end++) {
      starts.add(json.slice(0, end))
    }
  }
  return starts
}

/** The text with the start of a secret that ends right before a `…` masked: a title's cut, which no whole-value pattern matches. */
function maskCutStarts(text: string, starts: ReadonlySet<string>): string {
  if (!text.includes('…')) {
    return text
  }
  const pieces = text.split('…')
  for (let index = 0; index < pieces.length - 1; index++) {
    const piece = pieces[index]!
    const longest = Math.min(piece.length, ASSERT_TITLE_VALUE_MAX)
    for (let length = longest; length >= MIN_SECRET_LENGTH; length--) {
      if (starts.has(piece.slice(-length))) {
        pieces[index] = piece.slice(0, -length) + REDACTED_SECRET
        break
      }
    }
  }
  return pieces.join('…')
}

/** The redactor for an opened trace. A query redacts the same texts again for every page and every cut while it fits a budget, so redacted texts are remembered up to REDACTION_CACHE_CHARS. */
export function traceRedactor(
  trace: Pick<TraceLog, 'commands' | 'mutations'> &
    Partial<Pick<TraceLog, 'networkRequests'>>
): TraceRedactor {
  const passwords = typedPasswords(trace)
  const credentials = recordedCredentials(trace.networkRequests)
  // A header value was never typed, so it takes no per-character form; that form alone made a pattern of a few hundred rotating cookies too large to compile.
  const typed = [
    ...passwords.flatMap(capturedForms),
    ...credentials.flatMap((text) => [text, ...titleStart(text)])
  ]
  const starts = cutStarts([
    ...passwords.map(({ text }) => text),
    ...credentials
  ])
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
      const redacted = maskCutStarts(redactor.redactString(text), starts)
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
