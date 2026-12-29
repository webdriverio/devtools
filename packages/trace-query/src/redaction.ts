// What a query masks before text leaves the library: credential headers and the credentials they recorded, every value the trace shows was typed into a password field, and what the caller's patterns name.

import {
  ASSERT_TITLE_VALUE_MAX,
  assertTitleValue,
  createSecretRedactor,
  isCredentialHeader,
  MIN_SECRET_LENGTH,
  REDACTED_SECRET,
  walkRedaction,
  type TextSpan,
  type TraceLog
} from '@wdio/devtools-shared'
import { REDACTION_CACHE_CHARS } from './constants.js'
import { recordedCredentials } from './recorded-credentials.js'
import { masked, patternRedactor } from './redact-patterns.js'
import { typedPasswords, type TypedPassword } from './typed-passwords.js'
import type { RedactPatterns } from './types.js'

export interface TraceRedactor {
  /** The text with every typed password and recorded credential, in each form it is captured in, and what the patterns name replaced. */
  text(text: string): string
  /** The consecutive pieces of one text, each as `text` gives it, with its share of a value that lies over several of them masked too. */
  pieces(texts: readonly string[]): string[]
  /** A copy of the value with credential headers, cookie values and typed passwords replaced; the value itself when nothing changed. Pattern fields are not masked by key here: `returnedValue` runs `text` over the serialized result after. */
  value<T>(value: T): T
  /** Whether a header's value is masked by its name. */
  header(name: string): boolean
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

/** What each piece of a text holds of `spans`, which are of the whole text. */
function shares(texts: readonly string[], spans: TextSpan[]): TextSpan[][] {
  const joined: TextSpan[] = []
  for (const { start, end } of spans.sort((a, b) => a.start - b.start)) {
    const last = joined[joined.length - 1]
    if (last && start < last.end) {
      last.end = Math.max(last.end, end)
    } else {
      joined.push({ start, end })
    }
  }
  let from = 0
  let at = 0
  return texts.map(({ length }) => {
    const to = from + length
    while (joined[at] && joined[at]!.end <= from) {
      at++
    }
    const share: TextSpan[] = []
    for (let i = at; joined[i] && joined[i]!.start < to; i++) {
      const { start, end } = joined[i]!
      share.push({
        start: Math.max(start, from) - from,
        end: Math.min(end, to) - from
      })
    }
    from = to
    return share
  })
}

/** The redactor for an opened trace: the defaults, the credentials its headers recorded and the caller's patterns, each found in the text as given and masked together, so neither can hide from the other what it names. Redacted texts are remembered up to REDACTION_CACHE_CHARS. */
export function traceRedactor(
  trace: Pick<TraceLog, 'commands' | 'mutations'> &
    Partial<Pick<TraceLog, 'networkRequests'>>,
  patterns: RedactPatterns = {}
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
  const defaults = createSecretRedactor([], { authHeaders: true, typed })!
  const user = patternRedactor(patterns)
  const active = typed.length > 0 || user !== undefined
  const spansOf = (text: string) => [
    ...defaults.spans(text),
    ...(user?.masks(text) ?? [])
  ]
  const both = (text: string) =>
    maskCutStarts(masked(text, spansOf(text)), starts)
  const text = active ? remembered(both) : both
  return {
    text,
    pieces: (texts) => {
      const across = shares(texts, spansOf(texts.join('')))
      return texts.map((piece, at) =>
        across[at]!.length
          ? masked(piece, [...across[at]!, ...spansOf(piece)])
          : text(piece)
      )
    },
    value: <T>(value: T): T =>
      walkRedaction(value, { text, credentials: true, secrets: active }) as T,
    header: (name) => isCredentialHeader(name) || user?.header(name) === true
  }
}
