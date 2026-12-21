import { itemBudget, pageOf, queryBudgetOf } from './budget.js'
import { PAGE_SCOPE } from './constants.js'
import { traceStateOf, type TraceState } from './open-trace.js'
import { matchedText, returnedText } from './returned-text.js'
import type { Page, PageRequest, TraceHandle } from './types.js'

// A page always holds one line, so a line is cut until its JSON form, quotes and escapes included, fits the page.
function lineWithin(state: TraceState, line: string, budget: number): string {
  const cutTo = (maxChars: number) =>
    returnedText(line, { state, kind: 'transcript', maxChars })
  let max = budget
  let cut = cutTo(max)
  while (JSON.stringify(cut).length > budget && max > 1) {
    max = Math.max(1, max - (JSON.stringify(cut).length - budget))
    cut = cutTo(max)
  }
  return cut
}

/** The zip's `transcript.md` a page of lines at a time; undefined when the zip carries none. */
export function traceTranscript(
  handle: TraceHandle,
  request: PageRequest = {}
): Page<string> | undefined {
  queryBudgetOf(request.maxChars)
  const state = traceStateOf(handle)
  const { transcript } = state.data
  if (transcript === undefined) {
    return undefined
  }
  // Redacted whole first, so a field whose value runs onto later lines is masked with them.
  const lines = matchedText(state, transcript).split('\n')
  const budget = Math.max(
    1,
    itemBudget(lines.length, request.maxChars, PAGE_SCOPE.TRANSCRIPT)
  )
  return pageOf(
    lines.map((line) => lineWithin(state, line, budget)),
    request,
    { scope: PAGE_SCOPE.TRANSCRIPT }
  )
}
