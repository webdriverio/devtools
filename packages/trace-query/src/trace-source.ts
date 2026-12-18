import { parseCallSource } from '@wdio/devtools-shared'
import { contextLinesOf } from './action-detail.js'
import { actionByCallId } from './actions.js'
import { fitted, positiveInteger, queryBudgetOf } from './budget.js'
import { MAX_LIST_TEXT_CHARS, MAX_SOURCE_LINE_CHARS } from './constants.js'
import { traceStateOf, type TraceState } from './open-trace.js'
import { listed } from './output-folder.js'
import { returnedText } from './returned-text.js'
import { sourceAround } from './source-lines.js'
import type { TraceHandle, TraceSource, TraceSourceRequest } from './types.js'

function siteOf(
  state: TraceState,
  { callId, file, line }: TraceSourceRequest
): { file: string; line: number } {
  if (callId === undefined) {
    if (file === undefined || line === undefined) {
      throw new Error('Give a callId, or a file and a line')
    }
    return { file, line: positiveInteger('line', line) }
  }
  if (file !== undefined || line !== undefined) {
    throw new Error('Give either a callId or a file and a line, not both')
  }
  const { command } = actionByCallId(state.data, callId)
  const parsed = command.callSource && parseCallSource(command.callSource)
  if (!parsed) {
    throw new Error(`The action ${JSON.stringify(callId)} records no call site`)
  }
  return { file: parsed.file, line: positiveInteger('line', parsed.line) }
}

// A stack trace or a report names a file relative to the project, while the trace keys it by its absolute path.
function capturedFile(sources: Record<string, string>, file: string): string {
  if (Object.prototype.hasOwnProperty.call(sources, file)) {
    return file
  }
  const files = Object.keys(sources)
  const matches = files.filter(
    (key) => key.endsWith(`/${file}`) || key.endsWith(`\\${file}`)
  )
  if (matches.length === 1) {
    return matches[0]!
  }
  if (matches.length > 1) {
    throw new Error(
      `${file} names ${matches.length} captured files; give one whole:\n${listed(matches)}`
    )
  }
  throw new Error(
    files.length
      ? `The trace captured no source for ${file}; it holds:\n${listed(files)}`
      : `The trace captured no test source, so it has none for ${file}`
  )
}

interface SourceSite {
  state: TraceState
  file: string
  line: number
}

function sourceResult(
  { state, file, line }: SourceSite,
  lines: number,
  textChars: number
): TraceSource {
  const shown = returnedText(file, {
    state,
    kind: 'call-site',
    maxChars: Math.min(MAX_LIST_TEXT_CHARS, textChars)
  })
  const source = sourceAround(
    state.data.trace.sources,
    `${file}:${line}`,
    lines,
    Math.min(MAX_SOURCE_LINE_CHARS, textChars),
    (text, maxChars) => returnedText(text, { state, kind: 'source', maxChars })
  )
  if (!source) {
    throw new Error(`${shown} line ${line} cannot be shown`)
  }
  return { file: shown, line, source }
}

/** The test source around an action's call site, or around a line of a file the trace captured, `>` marking the line; context lines are dropped until it fits `maxChars`, then the line itself is cut. */
export function traceSource(
  handle: TraceHandle,
  request: TraceSourceRequest
): TraceSource {
  const budget = queryBudgetOf(request.maxChars)
  const contextLines = contextLinesOf(request)
  const state = traceStateOf(handle)
  const { sources } = state.data.trace
  const site = siteOf(state, request)
  const file = capturedFile(sources, site.file)
  const total = sources[file]!.split(/\r?\n/).length
  if (site.line > total) {
    throw new Error(`${file} has no line ${site.line}; it has ${total}`)
  }
  const at = { state, file, line: site.line }
  for (let lines = contextLines; lines > 0; lines--) {
    const result = sourceResult(at, lines, MAX_LIST_TEXT_CHARS)
    if (JSON.stringify(result).length <= budget) {
      return result
    }
  }
  // Escaping can grow a capped line sixfold, so the marked line and the file are cut against the serialized result.
  return fitted((cut) => sourceResult(at, 0, cut), MAX_LIST_TEXT_CHARS, budget)
}
