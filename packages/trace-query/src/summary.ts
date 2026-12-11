import {
  deviceLabel,
  retriedRows,
  traceOutcome,
  TRACE_OUTCOME,
  type Metadata,
  type TraceOutcome
} from '@wdio/devtools-shared'
import { actionTree } from './action-list.js'
import { clipText, queryBudgetOf } from './budget.js'
import {
  MAX_LIST_TEXT_CHARS,
  MAX_TITLE_CHARS,
  MIN_TEXT_CHARS,
  TRACE_ERROR_KIND
} from './constants.js'
import { isPageLine } from './console-text.js'
import { collectErrors } from './errors.js'
import { traceStateOf, type TraceState } from './open-trace.js'
import { returnedText } from './returned-text.js'
import { failedBranches, testTree, treeWithin } from './steps.js'
import type {
  BlankScreens,
  TestNode,
  TraceError,
  TraceHandle,
  TraceSummary,
  TraceSummaryRequest
} from './types.js'

function runInfo(state: TraceState, text: string): string {
  return returnedText(text, {
    state,
    kind: 'run-info',
    maxChars: MAX_TITLE_CHARS
  })
}

function browserOf(state: TraceState, metadata: Metadata): string | undefined {
  const capabilities = metadata.capabilities as
    { browserName?: unknown; browserVersion?: unknown } | undefined
  const name = capabilities?.browserName
  if (typeof name !== 'string' || !name) {
    return undefined
  }
  const version = capabilities?.browserVersion
  const label =
    typeof version === 'string' && version ? `${name} ${version}` : name
  return runInfo(state, label)
}

// A failed trace is explained by an action or a step that failed; a console line or request there is a symptom, not the cause.
function firstError(
  errors: readonly TraceError[],
  outcome: TraceOutcome
): TraceError | undefined {
  const of = (kind: TraceError['kind']) =>
    errors.find((error) => error.kind === kind)
  const cause = of(TRACE_ERROR_KIND.ACTION) ?? of(TRACE_ERROR_KIND.STEP)
  return cause ?? (outcome === TRACE_OUTCOME.FAILED ? undefined : errors[0])
}

// The tree is the one part of a summary that grows with the run, so past half the budget only its failed branches stay, as many as fit.
function boundedTests(
  tests: TestNode[],
  budget: number
): Pick<TraceSummary, 'tests' | 'omittedTests'> {
  const half = Math.floor(budget / 2)
  if (JSON.stringify(tests).length <= half) {
    return tests.length ? { tests } : {}
  }
  const failed = failedBranches(tests)
  const { kept, omitted } = treeWithin(failed.kept, half)
  return {
    ...(kept.length ? { tests: kept } : {}),
    omittedTests: failed.omitted + omitted
  }
}

function nodeCount(tests: readonly TestNode[]): number {
  return tests.reduce(
    (total, node) => total + 1 + nodeCount(node.children ?? []),
    0
  )
}

function errorCutTo(error: TraceError, chars: number): TraceError {
  return {
    ...error,
    message: clipText(error.message, chars),
    ...(error.title ? { title: clipText(error.title, chars) } : {}),
    ...(error.url ? { url: clipText(error.url, chars) } : {})
  }
}

/** The blank screens with only their first `kept` runs listed, the rest counted. */
function runsCutTo(blank: BlankScreens, kept: number): BlankScreens {
  const { runs, omittedRuns = 0, ...rest } = blank
  const omitted = omittedRuns + Math.max(0, runs.length - kept)
  return {
    ...rest,
    runs: runs.slice(0, kept),
    ...(omitted ? { omittedRuns: omitted } : {})
  }
}

// The tree only gets half the budget, so a summary still over it lists one blank run, cuts the first error's text, leaves the tree out, then lists no run, counting each.
function summaryWithin(whole: TraceSummary, budget: number): TraceSummary {
  const fits = (candidate: TraceSummary) =>
    JSON.stringify(candidate).length <= budget
  if (fits(whole)) {
    return whole
  }
  const summary = whole.blankScreens
    ? { ...whole, blankScreens: runsCutTo(whole.blankScreens, 1) }
    : whole
  if (fits(summary)) {
    return summary
  }
  const { firstError: error } = summary
  for (const chars of [MAX_LIST_TEXT_CHARS, MIN_TEXT_CHARS]) {
    const cut = error
      ? { ...summary, firstError: errorCutTo(error, chars) }
      : summary
    if (fits(cut)) {
      return cut
    }
  }
  const { tests, omittedTests, ...rest } = summary
  const omitted = (omittedTests ?? 0) + nodeCount(tests ?? [])
  const treeless: TraceSummary = {
    ...rest,
    ...(error ? { firstError: errorCutTo(error, MIN_TEXT_CHARS) } : {}),
    ...(omitted > 0 ? { omittedTests: omitted } : {})
  }
  // A run's callIds are as long as the zip wrote them, so a run alone can outgrow the budget.
  return fits(treeless) || !treeless.blankScreens
    ? treeless
    : { ...treeless, blankScreens: runsCutTo(treeless.blankScreens, 0) }
}

/** Whether a blank-screen result says anything worth a place in the summary. */
const worthListing = (blank: BlankScreens | undefined): blank is BlankScreens =>
  Boolean(blank && (blank.blank || blank.unchecked || blank.unreadable))

/** What the trace holds and how it went, small enough to read first. */
export function traceSummary(
  handle: TraceHandle,
  request: TraceSummaryRequest = {}
): TraceSummary {
  const budget = queryBudgetOf(request.maxChars)
  const state = traceStateOf(handle)
  const { data } = state
  const { metadata, commands } = data.trace
  const errors = collectErrors(state)
  const count = (kind: TraceError['kind']) =>
    errors.filter((error) => error.kind === kind).length
  const outcome = traceOutcome(data)
  const browser = browserOf(state, metadata)
  const error = firstError(errors, outcome)
  return summaryWithin(
    {
      ...(metadata.runner ? { runner: runInfo(state, metadata.runner) } : {}),
      ...(browser ? { browser } : {}),
      ...(metadata.device
        ? { device: runInfo(state, deviceLabel(metadata.device)) }
        : {}),
      durationMs: Math.round(data.duration),
      outcome,
      counts: {
        actions: actionTree(data).length,
        failedActions: count(TRACE_ERROR_KIND.ACTION),
        failedSteps: count(TRACE_ERROR_KIND.STEP),
        consoleErrors: count(TRACE_ERROR_KIND.CONSOLE),
        testOutputErrors: data.trace.consoleLogs.filter(
          (log) => log.type === 'error' && !isPageLine(log)
        ).length,
        failedRequests: count(TRACE_ERROR_KIND.REQUEST)
      },
      ...(error ? { firstError: error } : {}),
      ...boundedTests(testTree(state, retriedRows(commands)), budget),
      ...(worthListing(request.blankScreens)
        ? { blankScreens: request.blankScreens }
        : {})
    },
    budget
  )
}
