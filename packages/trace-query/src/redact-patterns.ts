// What a caller names to mask on top of the defaults: header names, query parameters, body fields and literal texts.

import {
  createSecretRedactor,
  escapeRegExp,
  MIN_SECRET_LENGTH,
  REDACTED_SECRET,
  secretVariants,
  type TextSpan
} from '@wdio/devtools-shared'
import { MAX_REDACT_PATTERN_CHARS, MAX_REDACT_PATTERNS } from './constants.js'
import type { RedactPatterns } from './types.js'

const FIELDS = ['headers', 'queryParams', 'bodyFields', 'text'] as const

function checkedEntry(field: string, entry: unknown, at: number): void {
  const where = `redactPatterns.${field}[${at}]`
  if (typeof entry !== 'string' || entry.trim() === '') {
    throw new TypeError(`${where} must be a non-empty string`)
  }
  if (entry.length > MAX_REDACT_PATTERN_CHARS) {
    throw new RangeError(
      `${where} may hold at most ${MAX_REDACT_PATTERN_CHARS} characters`
    )
  }
  if (field !== 'text' && entry !== entry.trim()) {
    throw new TypeError(
      `${where} has spaces around it, so it would match no name`
    )
  }
  if (field === 'text' && [...entry.trim()].length < MIN_SECRET_LENGTH) {
    throw new RangeError(
      `${where} is shorter than ${MIN_SECRET_LENGTH} characters, so it would rewrite unrelated text`
    )
  }
}

function checkedList(field: string, entries: unknown): readonly string[] {
  if (!Array.isArray(entries)) {
    throw new TypeError(`redactPatterns.${field} must be a list of strings`)
  }
  if (entries.length > MAX_REDACT_PATTERNS) {
    throw new RangeError(
      `redactPatterns.${field} may hold at most ${MAX_REDACT_PATTERNS} entries`
    )
  }
  const copy: unknown[] = [...entries]
  copy.forEach((entry, at) => checkedEntry(field, entry, at))
  return Object.freeze(copy as string[])
}

/** A frozen copy of the patterns once checked, so neither a typo nor a later change by the caller can mask other than what was checked. */
export function checkedRedactPatterns(
  patterns: unknown
): Readonly<RedactPatterns> | undefined {
  if (patterns === undefined) {
    return undefined
  }
  if (
    typeof patterns !== 'object' ||
    patterns === null ||
    Array.isArray(patterns)
  ) {
    throw new TypeError(
      `redactPatterns must be an object with ${FIELDS.join(', ')}`
    )
  }
  const checked: Record<string, readonly string[]> = {}
  for (const [field, entries] of Object.entries(patterns)) {
    if (!(FIELDS as readonly string[]).includes(field)) {
      throw new TypeError(
        `redactPatterns has an unknown field ${JSON.stringify(field)}: use ${FIELDS.join(', ')}`
      )
    }
    if (entries !== undefined) {
      checked[field] = checkedList(field, entries)
    }
  }
  return Object.freeze(checked as RedactPatterns)
}

/** The names as one alternation, in each form shared's redactor knows them by, longest first. */
function alternation(names: readonly string[]): string {
  const forms = [...new Set(names.flatMap(secretVariants))]
  return forms
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|')
}

/** The end of the character at `i` of a string that is itself inside a JSON string, where its escapes are escaped again. */
function innerCharEnd(text: string, i: number): number {
  return text[i] === '\\' ? i + 2 : i + 1
}

/** The end of the JSON string opening at `from` with `quote`, `\"` for one nested in another string; the text's end when it ends inside. */
function stringEnd(text: string, from: number, quote: string): number {
  const nested = quote !== '"'
  const escape = nested ? '\\\\' : '\\'
  let i = from + quote.length
  while (i < text.length) {
    if (text.startsWith(quote, i)) {
      return i + quote.length
    }
    const at = text.startsWith(escape, i) ? i + escape.length : i
    i = nested ? innerCharEnd(text, at) : at + 1
  }
  return text.length
}

function compoundEnd(text: string, from: number, quote: string): number {
  let depth = 0
  let i = from
  while (i < text.length) {
    if (text.startsWith(quote, i)) {
      i = stringEnd(text, i, quote)
      continue
    }
    const char = text[i]
    if (char === '{' || char === '[') {
      depth++
    } else if ((char === '}' || char === ']') && --depth === 0) {
      return i + 1
    }
    i++
  }
  return text.length
}

const SCALAR = /[^,}\]\s\\"]*/y

function jsonValueEnd(text: string, from: number, quote: string): number {
  if (text.startsWith(quote, from)) {
    return stringEnd(text, from, quote)
  }
  if (text[from] === '{' || text[from] === '[') {
    return compoundEnd(text, from, quote)
  }
  SCALAR.lastIndex = from
  SCALAR.exec(text)
  return SCALAR.lastIndex
}

/** A span to mask, read as `text` when given and as the mask otherwise. */
export interface Mask extends TextSpan {
  text?: string
}

/** The text with every span masked. Overlapping spans are joined and read as the mask, unless one holds the rest; a span's line breaks stay after its mask, so lines keep their numbers. */
export function masked(text: string, masks: readonly Mask[]): string {
  const sorted = [...masks].sort((a, b) => a.start - b.start || b.end - a.end)
  let out = ''
  let last = 0
  for (let at = 0; at < sorted.length;) {
    const first = sorted[at]!
    let end = first.end
    for (at++; at < sorted.length && sorted[at]!.start < end; at++) {
      end = Math.max(end, sorted[at]!.end)
    }
    const breaks = text.slice(first.start, end).split('\n').length - 1
    const mask =
      end === first.end ? (first.text ?? REDACTED_SECRET) : REDACTED_SECRET
    out += `${text.slice(last, first.start)}${mask}${'\n'.repeat(breaks)}`
    last = end
  }
  return out + text.slice(last)
}

/** Each value a matched key holds, whatever its type, to be read as the masked string; a value scan moves the search past it, so the time is linear. */
function jsonFieldMasks(text: string, key: RegExp): Mask[] {
  const masks: Mask[] = []
  key.lastIndex = 0
  for (let match = key.exec(text); match; match = key.exec(text)) {
    const quote = `${match[1]}"`
    const from = key.lastIndex
    const end = jsonValueEnd(text, from, quote)
    if (end > from) {
      masks.push({
        start: from,
        end,
        text: `${quote}${REDACTED_SECRET}${quote}`
      })
      key.lastIndex = end
    }
  }
  return masks
}

function formFieldMasks(text: string, field: RegExp): Mask[] {
  return Array.from(text.matchAll(field), (match) => {
    const end = match.index + match[0].length
    return { start: end - match[1]!.length, end }
  })
}

/** A global, case-insensitive pattern of the names between two fixed parts; undefined without names. */
function aroundNames(
  names: readonly string[],
  before: string,
  after: string
): RegExp | undefined {
  if (!names.length) {
    return undefined
  }
  // eslint-disable-next-line security/detect-non-literal-regexp -- every name is escaped, and the parts around them are fixed
  return new RegExp(`${before}(?:${alternation(names)})${after}`, 'gi')
}

/** A JSON key, or one inside a JSON string, then its colon; the value is found by a scan rather than the pattern. */
const JSON_KEY = [String.raw`(\\?)"`, String.raw`\1"\s*:\s*`] as const

/** `name=value` after the start, a character no name holds, or a `?` or `&` URL-encoded any number of times or JSON-escaped; the value runs to a literal separator, so an encoded one inside stays masked. */
const FORM_FIELD = [
  String.raw`(?:^|[^\w.~%-]|%(?:25)*(?:3F|26)|\\u00(?:3F|26))`,
  String.raw`(?:=|%(?:25)*3D|\\u003D)([^&#\s"'<>\\\x60]+)`
] as const

export interface PatternRedactor {
  /** Where the text holds the named fields' values and the named texts, all found in the text as given. */
  masks(text: string, joined?: boolean): Mask[]
  /** The text with those masked. */
  text(text: string): string
  /** Whether a header is named, compared case-insensitively. */
  header(name: string): boolean
}

/** The redactor for the caller's patterns, or undefined when they name nothing. */
export function patternRedactor({
  headers = [],
  queryParams = [],
  bodyFields = [],
  text = []
}: RedactPatterns): PatternRedactor | undefined {
  if (
    !headers.length &&
    !queryParams.length &&
    !bodyFields.length &&
    !text.length
  ) {
    return undefined
  }
  const named = new Set(headers.map((name) => name.toLowerCase()))
  // A key in JSON held inside a JSON string is escaped twice, so each name is also searched for escaped once more.
  const keys = [...headers, ...bodyFields].flatMap((name) => [
    name,
    JSON.stringify(name).slice(1, -1)
  ])
  const jsonKey = aroundNames(keys, ...JSON_KEY)
  const formField = aroundNames(
    [...headers, ...queryParams, ...bodyFields],
    ...FORM_FIELD
  )
  const literals = createSecretRedactor(text)
  const masks = (input: string, joined?: boolean): Mask[] => [
    ...(jsonKey ? jsonFieldMasks(input, jsonKey) : []),
    ...(formField ? formFieldMasks(input, formField) : []),
    ...(literals ? literals.spans(input, joined) : [])
  ]
  return {
    header: (name) => named.has(name.toLowerCase()),
    masks,
    text: (input) => masked(input, masks(input))
  }
}
