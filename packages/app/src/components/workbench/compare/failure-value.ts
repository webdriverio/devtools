import { stripAnsi, type TestError } from '@wdio/devtools-shared'

/** Shorter values, and these, appear in too many responses to point at one. */
const MIN_FAILURE_VALUE_LENGTH = 3
const TOO_COMMON = new Set(['undefined', 'null', 'true', 'false', 'NaN'])

function unquoted(text: string): string {
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      const value: unknown = JSON.parse(text)
      if (typeof value === 'string') {
        return value
      }
    } catch {
      /* not a JSON string literal: keep it as written */
    }
  }
  return text
}

// A matcher message names the value on a line such as `Received string:  "playa"`.
function receivedInMessage(message: string | undefined): string | undefined {
  for (const line of stripAnsi(message ?? '').split('\n')) {
    const text = line.trim()
    const colon = text.indexOf(':')
    if (text.startsWith('Received') && colon > 0) {
      return unquoted(text.slice(colon + 1).trim())
    }
  }
  return undefined
}

/** The value a failed assertion received, when it is specific enough to look for in the run's responses. */
export function failureValue(error: TestError | undefined): string | undefined {
  const direct = [error?.actual, error?.matcherResult?.actual].find(
    (value) => typeof value === 'string' || typeof value === 'number'
  )
  const value = (
    direct === undefined ? receivedInMessage(error?.message) : String(direct)
  )?.trim()
  return value &&
    value.length >= MIN_FAILURE_VALUE_LENGTH &&
    !TOO_COMMON.has(value)
    ? value
    : undefined
}

const WORD_CHAR = /\w/
const NUMBER_CHAR = /[\d.]/

// A value must not run on into the text around it, so 100 is not found in 1000, 1.005 or -100, nor Log in Login.
function holdsStandalone(text: string, form: string): boolean {
  const numeric = form !== '' && !Number.isNaN(Number(form))
  const joins = (char: string | undefined) =>
    char !== undefined &&
    (WORD_CHAR.test(char) || (numeric && NUMBER_CHAR.test(char)))
  const guardStart = WORD_CHAR.test(form[0] ?? '')
  const guardEnd = WORD_CHAR.test(form[form.length - 1] ?? '')
  for (
    let at = text.indexOf(form);
    at !== -1;
    at = text.indexOf(form, at + 1)
  ) {
    const signed = numeric && text[at - 1] === '-'
    const before = guardStart && (joins(text[at - 1]) || signed)
    const after = guardEnd && joins(text[at + form.length])
    if (!before && !after) {
      return true
    }
  }
  return false
}

/** Whether a response body (or one of its lines) holds the value on its own: as written, JSON-escaped, or with its slashes escaped. */
export function bodyCarries(body: string | undefined, value: string): boolean {
  if (!body) {
    return false
  }
  const escaped = JSON.stringify(value).slice(1, -1)
  const forms = new Set([value, escaped, escaped.split('/').join('\\/')])
  return [...forms].some((form) => holdsStandalone(body, form))
}
