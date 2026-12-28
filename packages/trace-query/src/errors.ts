import {
  isFailedRequest,
  repeatedFailures,
  retriedRows,
  stepsFailedOnTheirOwn,
  type ConsoleLog,
  type FailedStep,
  type NetworkRequest
} from '@wdio/devtools-shared'
import { actionTree } from './action-list.js'
import { ownFailure, sinceStart } from './actions.js'
import { clipText, pageOf, queryBudgetOf } from './budget.js'
import { consoleText, isPageError } from './console-text.js'
import {
  ACTION_STATUS,
  MAX_LIST_TEXT_CHARS,
  MAX_TITLE_CHARS,
  PAGE_SCOPE,
  TRACE_ERROR_KIND
} from './constants.js'
import { traceStateOf, type TraceState } from './open-trace.js'
import { traceRedactor } from './redaction.js'
import { matchedText, returnedText } from './returned-text.js'
import type {
  ActionNode,
  OrderedAction,
  Page,
  PageRequest,
  TraceError,
  TraceHandle
} from './types.js'

// A zip's HAR keeps a transport failure's text, when the capture side had one, as the status text of its status 0; the reader returns the browser's reason as `error`.
function requestMessage(request: NetworkRequest): string {
  if (!request.status) {
    return request.error || request.statusText || 'No response'
  }
  const http = `HTTP ${request.status} ${request.statusText ?? ''}`.trim()
  return request.error ? `${http}, then ${request.error}` : http
}

function titleOf(state: TraceState, title: string): string {
  return returnedText(title, {
    state,
    kind: 'title',
    maxChars: MAX_TITLE_CHARS
  })
}

function messageOf(
  state: TraceState,
  message: string,
  kind: 'error' | 'console' = 'error'
): string {
  return returnedText(message, { state, kind, maxChars: MAX_LIST_TEXT_CHARS })
}

/** The error of a test as a list of tests shows it: masked by what the run recorded, and cut. */
export function errorText(
  run: Parameters<typeof traceRedactor>[0]
): (message: string) => string {
  let redactor: ReturnType<typeof traceRedactor> | undefined
  return (message) =>
    clipText(
      (redactor ??= traceRedactor(run)).text(message),
      MAX_LIST_TEXT_CHARS
    )
}

function actionError(state: TraceState, action: OrderedAction): TraceError {
  const { command } = action
  return {
    kind: TRACE_ERROR_KIND.ACTION,
    timeMs: action.startMs,
    callId: action.callId,
    title: titleOf(state, command.title ?? command.command),
    message: messageOf(state, ownFailure(command) ?? '')
  }
}

function stepError(state: TraceState, step: FailedStep): TraceError {
  return {
    kind: TRACE_ERROR_KIND.STEP,
    timeMs: sinceStart(state.data, step.startTime),
    callId: step.callId,
    title: titleOf(state, step.title),
    message: messageOf(state, step.error)
  }
}

type LastStarted = (timeMs: number) => { callId?: string }

/** The action last started at or before a moment; nothing before the first action. */
function lastStartedBefore(tree: readonly ActionNode[]): LastStarted {
  return (timeMs) => {
    let last: string | undefined
    for (const { action } of tree) {
      if (action.startMs > timeMs) {
        break
      }
      last = action.callId
    }
    return last === undefined ? {} : { callId: last }
  }
}

function consoleError(
  state: TraceState,
  log: ConsoleLog,
  near: LastStarted
): TraceError {
  const timeMs = sinceStart(state.data, log.timestamp)
  const text = consoleText(log)
  return withSymptom(
    {
      kind: TRACE_ERROR_KIND.CONSOLE,
      timeMs,
      ...near(timeMs),
      message: messageOf(state, text, 'console')
    },
    matchedText(state, text)
  )
}

function requestError(
  state: TraceState,
  request: NetworkRequest,
  near: LastStarted
): TraceError {
  const timeMs = sinceStart(state.data, request.startTime)
  const listed = { state, maxChars: MAX_LIST_TEXT_CHARS }
  const { method, url, status } = request
  // The same request but for its query, failing the same way.
  return withSymptom(
    {
      kind: TRACE_ERROR_KIND.REQUEST,
      timeMs,
      ...near(timeMs),
      message: messageOf(state, requestMessage(request)),
      ...(request.method
        ? {
            method: returnedText(request.method, { ...listed, kind: 'method' })
          }
        : {}),
      url: returnedText(request.url, { ...listed, kind: 'url' }),
      ...(request.status !== undefined ? { status: request.status } : {}),
      requestId: request.id
    },
    method,
    matchedText(state, url.split('?')[0] ?? ''),
    status,
    matchedText(state, requestMessage(request))
  )
}

/** Failed top-level actions, steps that failed on their own, console errors and failed requests, by time. */
export function collectErrors(state: TraceState): TraceError[] {
  const { data } = state
  const { consoleLogs, networkRequests, commands } = data.trace
  const tree = actionTree(data)
  const near = lastStartedBefore(tree)
  const repeated = repeatedFailures(commands)
  return [
    ...tree
      .filter(
        ({ status, action }) =>
          status === ACTION_STATUS.FAILED && !repeated.has(action.command)
      )
      .map((node) => actionError(state, node.action)),
    ...stepsFailedOnTheirOwn(
      data.groups ?? [],
      commands,
      retriedRows(commands)
    ).map((step) => stepError(state, step)),
    // The runner's own failure output repeats the failed action or step listed above, so only the page's errors are listed.
    ...consoleLogs
      .filter(isPageError)
      .map((log) => consoleError(state, log, near)),
    ...networkRequests
      .filter(isFailedRequest)
      .map((request) => requestError(state, request, near))
  ].sort((a, b) => a.timeMs - b.timeMs)
}

const failsATest = ({ kind }: TraceError) =>
  kind === TRACE_ERROR_KIND.ACTION || kind === TRACE_ERROR_KIND.STEP

/** By error, what its cut texts say in full: two long ones can differ only past the cut. */
const symptoms = new WeakMap<TraceError, string>()

const withSymptom = (error: TraceError, ...parts: unknown[]): TraceError => {
  symptoms.set(error, JSON.stringify([error.kind, ...parts]))
  return error
}

/** Failed actions and steps first, so what failed the test is not looked for among the page's own noise; then its symptoms, each listed once with how often it came. */
function mostTellingFirst(errors: readonly TraceError[]): TraceError[] {
  const listed = new Map<string, TraceError>()
  for (const error of errors.filter((each) => !failsATest(each))) {
    const key = symptoms.get(error) ?? ''
    const first = listed.get(key)
    listed.set(key, first ? { ...first, times: (first.times ?? 1) + 1 } : error)
  }
  return [...errors.filter(failsATest), ...listed.values()]
}

/** Every error the trace records: failed actions and steps by time, then console errors and failed requests by time, a page at a time. A failed wait is listed once; its failed polls are in its detail and its action row. */
export function traceErrors(
  handle: TraceHandle,
  request: PageRequest = {}
): Page<TraceError> {
  queryBudgetOf(request.maxChars)
  const errors = mostTellingFirst(collectErrors(traceStateOf(handle)))
  return pageOf(errors, request, { scope: PAGE_SCOPE.ERRORS })
}
