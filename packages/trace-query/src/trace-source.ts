import { parseCallSource } from '@wdio/devtools-shared'
import { contextLinesOf } from './action-detail.js'
import { actionByCallId } from './actions.js'
import { positiveInteger, queryBudgetOf } from './budget.js'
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

/** The test source around an action's call site, or around a line of a file the trace captured, `>` marking the line; context lines are dropped until it fits `maxChars`. */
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
  const shownFile = returnedText(file, {
    state,
    kind: 'call-site',
    maxChars: MAX_LIST_TEXT_CHARS
  })
  for (let lines = contextLines; ; lines--) {
    const source = sourceAround(
      sources,
      `${file}:${site.line}`,
      lines,
      MAX_SOURCE_LINE_CHARS,
      (text, maxChars) =>
        returnedText(text, { state, kind: 'source', maxChars })
    )
    if (!source) {
      throw new Error(`${shownFile} line ${site.line} cannot be shown`)
    }
    const result = { file: shownFile, line: site.line, source }
    if (lines === 0 || JSON.stringify(result).length <= budget) {
      return result
    }
  }
}
