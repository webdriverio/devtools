import {
  isFailedRequest,
  retriedRows,
  type ConsoleLog,
  type NetworkRequest
} from '@wdio/devtools-shared'
import { actionTree } from './action-list.js'
import { ownFailure, sinceStart } from './actions.js'
import { pageOf, queryBudgetOf } from './budget.js'
import { consoleText, isPageError } from './console-text.js'
import {
  ACTION_STATUS,
  MAX_LIST_TEXT_CHARS,
  MAX_TITLE_CHARS,
  PAGE_SCOPE,
  TRACE_ERROR_KIND
} from './constants.js'
import { traceStateOf, type TraceState } from './open-trace.js'
import { returnedText } from './returned-text.js'
import { stepsFailedOnTheirOwn } from './steps.js'
import type {
  ActionNode,
  FailedStep,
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
  return {
    kind: TRACE_ERROR_KIND.CONSOLE,
    timeMs,
    ...near(timeMs),
    message: messageOf(state, consoleText(log), 'console')
  }
}

function requestError(
  state: TraceState,
  request: NetworkRequest,
  near: LastStarted
): TraceError {
  const timeMs = sinceStart(state.data, request.startTime)
  const listed = { state, maxChars: MAX_LIST_TEXT_CHARS }
  return {
    kind: TRACE_ERROR_KIND.REQUEST,
    timeMs,
    ...near(timeMs),
    message: messageOf(state, requestMessage(request)),
    ...(request.method
      ? { method: returnedText(request.method, { ...listed, kind: 'method' }) }
      : {}),
    url: returnedText(request.url, { ...listed, kind: 'url' }),
    ...(request.status !== undefined ? { status: request.status } : {})
  }
}

/** Failed top-level actions, steps that failed on their own, console errors and failed requests, by time. */
export function collectErrors(state: TraceState): TraceError[] {
  const { data } = state
  const { consoleLogs, networkRequests, commands } = data.trace
  const tree = actionTree(data)
  const near = lastStartedBefore(tree)
  return [
    ...tree
      .filter((node) => node.status === ACTION_STATUS.FAILED)
      .map((node) => actionError(state, node.action)),
    ...stepsFailedOnTheirOwn(data, retriedRows(commands)).map((step) =>
      stepError(state, step)
    ),
    // The runner's own failure output repeats the failed action or step listed above, so only the page's errors are listed.
    ...consoleLogs
      .filter(isPageError)
      .map((log) => consoleError(state, log, near)),
    ...networkRequests
      .filter(isFailedRequest)
      .map((request) => requestError(state, request, near))
  ].sort((a, b) => a.timeMs - b.timeMs)
}

/** Every error the trace records, in time order, a page at a time. A failed wait is listed once; its failed polls are in its detail and its action row. */
export function traceErrors(
  handle: TraceHandle,
  request: PageRequest = {}
): Page<TraceError> {
  queryBudgetOf(request.maxChars)
  return pageOf(collectErrors(traceStateOf(handle)), request, {
    scope: PAGE_SCOPE.ERRORS
  })
}
