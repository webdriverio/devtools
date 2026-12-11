import { isCredentialHeader, REDACTED_SECRET } from '@wdio/devtools-shared'
import { clipText } from './budget.js'
import type { TraceState } from './open-trace.js'
import type { HeaderField } from './types.js'

/** What a returned text is. Redaction masks a credential header by its name and every other text by the values it holds; the kind names each call site's text, so a rule for one kind has one place to go. */
export type TextKind =
  | { kind: 'console' }
  | { kind: 'console-source' }
  | { kind: 'url' }
  | { kind: 'origin' }
  | { kind: 'method' }
  | { kind: 'status-text' }
  | { kind: 'mime-type' }
  | { kind: 'header-name'; field: HeaderField }
  | { kind: 'header'; field: HeaderField; name: string }
  | { kind: 'body'; mimeType?: string }
  | { kind: 'body-unavailable' }
  | { kind: 'accessibility-tree' }
  | { kind: 'screenshot-unavailable' }
  | { kind: 'run-info' }
  | { kind: 'title' }
  | { kind: 'command' }
  | { kind: 'selector' }
  | { kind: 'error' }
  | { kind: 'value' }
  | { kind: 'call-site' }
  | { kind: 'source' }
  | { kind: 'transcript' }

export type TextContext = TextKind & {
  state: TraceState
  /** Characters the text may take, the note of a cut included. */
  maxChars: number
}

function redacted(text: string, context: TextContext): string {
  const { redactor } = context.state
  if (!redactor) {
    return text
  }
  if (context.kind === 'header' && isCredentialHeader(context.name)) {
    return REDACTED_SECRET
  }
  return redactor.text(text)
}

// The one exit for text taken from the run or the page. It is redacted before it is cut, or a cut could leave the start of a password showing.
export function returnedText(text: string, context: TextContext): string {
  return clipText(redacted(text, context), context.maxChars)
}

/** The text a filter matches: redacted as a result would show it, so a search cannot find what the result masks. */
export function matchedText(state: TraceState, text: string): string {
  return state.redactor ? state.redactor.text(text) : text
}

/** What a value nested too deeply to walk reads as: its credentials are masked only by the walk, so none of it is returned. */
export const VALUE_TOO_DEEP = '(nested too deeply to redact, so left out)'

/** A value walked for credentials and typed passwords. */
function redactedJson(value: unknown, state: TraceState): string | undefined {
  const { redactor } = state
  if (!redactor) {
    return JSON.stringify(value) as string | undefined
  }
  let walked: unknown
  try {
    walked = redactor.value(value)
  } catch {
    return JSON.stringify(VALUE_TOO_DEEP)
  }
  return JSON.stringify(walked) as string | undefined
}

/** A captured value as JSON, credential headers and cookies masked by key and typed passwords by value, then cut as text; undefined when it has no JSON form. */
export function returnedValue(
  value: unknown,
  context: TextContext
): string | undefined {
  const json = redactedJson(value, context.state)
  return json === undefined ? undefined : returnedText(json, context)
}
