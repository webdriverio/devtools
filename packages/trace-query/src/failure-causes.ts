import {
  allSteps,
  failedStepRow,
  failureClues,
  namesACause,
  requestsWorthReading,
  retriedRows,
  type CommandLog,
  type ConsoleLog,
  type FailureClue,
  type FailedStep,
  type FailureEvidence,
  type NetworkRequest
} from '@wdio/devtools-shared'
import { traceActionDetail } from './action-detail.js'
import { actionByCallId, actionStatus, mirroredRow } from './actions.js'
import { budgetOf, queryBudgetOf } from './budget.js'
import { consoleText } from './console-text.js'
import {
  ACTION_STATUS,
  MAX_LIST_TEXT_CHARS,
  MAX_TITLE_CHARS,
  MIN_QUERY_CHARS
} from './constants.js'
import { bodyText } from './network-request.js'
import { traceStateOf, type TraceState } from './open-trace.js'
import { matchedText, returnedText, returnedValue } from './returned-text.js'
import type {
  ActionDetail,
  ActionDetailOptions,
  FailureCause,
  TraceHandle
} from './types.js'

/** `row` with these fields read through a function, so a long trace redacts only the texts the rules look at. */
function reading<T extends object>(
  row: T,
  fields: { [K in keyof T]?: () => T[K] }
): T {
  const getters = Object.entries(fields).map(([name, get]) => [
    name,
    { get, enumerable: true, configurable: true }
  ])
  return Object.defineProperties({ ...row }, Object.fromEntries(getters))
}

// The rules cut what they quote, so everything they read is redacted first: a cut could leave the start of a password that no pattern matches.
function redactedRows(state: TraceState) {
  const text = (value: string) => matchedText(state, value)
  const maybe = (value: string | undefined) => value && text(value)
  const value = (captured: unknown): unknown => {
    const json = returnedValue(captured, {
      state,
      kind: 'value',
      maxChars: Number.MAX_SAFE_INTEGER
    })
    try {
      return json === undefined ? undefined : JSON.parse(json)
    } catch {
      return undefined
    }
  }
  const command = (row: CommandLog) =>
    reading(row, {
      snapshotText: () => maybe(row.snapshotText),
      selector: () => maybe(row.selector),
      result: () => value(row.result),
      args: () => (value(row.args) as CommandLog['args'] | undefined) ?? [],
      error: () =>
        row.error && { ...row.error, message: text(row.error.message) }
    })
  const request = (row: NetworkRequest, body: string | undefined) =>
    reading(row, {
      url: () => text(row.url),
      statusText: () => maybe(row.statusText),
      error: () => maybe(row.error),
      responseBody: () => maybe(body ?? row.responseBody)
    })
  const log = (row: ConsoleLog) =>
    reading(row, { args: () => [text(consoleText(row))] })
  return { command, request, log }
}

async function bodiesFor(
  state: TraceState,
  failed: CommandLog
): Promise<Map<NetworkRequest, string>> {
  const bodies = new Map<NetworkRequest, string>()
  const { networkRequests } = state.data.trace
  for (const request of requestsWorthReading(networkRequests, failed)) {
    const body = await bodyText(state, request)
    if (typeof body === 'string') {
      bodies.set(request, body)
    }
  }
  return bodies
}

function causeOf(state: TraceState, clue: FailureClue): FailureCause {
  const text = (value: string, maxChars = MAX_LIST_TEXT_CHARS) =>
    returnedText(value, { state, kind: 'error', maxChars })
  return {
    kind: clue.kind,
    ...(namesACause(clue) ? { likely: true as const } : {}),
    text: text(clue.headline),
    ...(clue.detail ? { detail: text(clue.detail) } : {}),
    ...(clue.advice ? { advice: clue.advice } : {}),
    ...(clue.requestId === undefined ? {} : { requestId: clue.requestId }),
    ...(clue.suggestions
      ? {
          onPage: clue.suggestions.map(({ label, selector }) => ({
            label: text(label, MAX_TITLE_CHARS),
            selector: text(selector)
          }))
        }
      : {})
  }
}

/** The failed row a callId names, a step that ended with its own error in the shape of one, and where it stands among the commands when it is one. */
function failedRowOf(
  { data }: TraceState,
  callId: string
): { command: CommandLog; index?: number } | undefined {
  const step = allSteps(data.groups ?? []).find(
    (each): each is FailedStep =>
      each.callId === callId && each.error !== undefined
  )
  const { commands } = data.trace
  const retried = retriedRows(commands)
  const isFailed = (row: CommandLog) =>
    actionStatus(row, retried) === ACTION_STATUS.FAILED
  // The row a step stands for knows its element and its page, which the step does not.
  const mirrored = step && mirroredRow(data.groups, callId, commands)
  if (step && (mirrored === undefined || !isFailed(commands[mirrored]!))) {
    return { command: failedStepRow(step) }
  }
  const { index, command } = actionByCallId(data, callId)
  return isFailed(command) ? { command, index } : undefined
}

/** Why a failed action, or a step that ended with its own error, most likely failed, by what the trace recorded around it: strongest first, the weakest left out until the list fits `maxChars`, and empty when nothing explains it or the action did not fail. */
export async function traceFailureCauses(
  handle: TraceHandle,
  callId: string,
  options: { maxChars?: number } = {}
): Promise<FailureCause[]> {
  const budget = budgetOf(options.maxChars)
  const state = traceStateOf(handle)
  const { trace, groups } = state.data
  const failed = failedRowOf(state, callId)
  if (!failed) {
    return []
  }
  const { command, index } = failed
  const bodies = await bodiesFor(state, command)
  const redacted = redactedRows(state)
  const commands = trace.commands.map(redacted.command)
  const evidence: FailureEvidence = {
    commands,
    networkRequests: trace.networkRequests.map((row) =>
      redacted.request(row, bodies.get(row))
    ),
    consoleLogs: trace.consoleLogs.map(redacted.log),
    ...(groups ? { groups } : {})
  }
  const row = index === undefined ? redacted.command(command) : commands[index]!
  const causes = failureClues(row, evidence).map((clue) => causeOf(state, clue))
  while (causes.length > 0 && JSON.stringify(causes).length > budget) {
    causes.pop()
  }
  return causes
}

// What `"causes":` and its comma add to the action's own object.
const CAUSES_FIELD_CHARS = 10

/** One action in full, as `traceActionDetail` returns it, with why it most likely failed; both within `maxChars`, the causes in at most a third of it. */
export async function traceActionWithCauses(
  handle: TraceHandle,
  callId: string,
  options: ActionDetailOptions = {}
): Promise<ActionDetail & { causes?: FailureCause[] }> {
  const budget = queryBudgetOf(options.maxChars)
  // The action itself comes first, so it keeps the least any query is given.
  const forCauses = Math.min(
    Math.floor(budget / 3),
    budget - MIN_QUERY_CHARS - CAUSES_FIELD_CHARS
  )
  const causes =
    forCauses > 0
      ? await traceFailureCauses(handle, callId, { maxChars: forCauses })
      : []
  if (causes.length === 0) {
    return traceActionDetail(handle, callId, options)
  }
  const left = budget - JSON.stringify(causes).length - CAUSES_FIELD_CHARS
  const detail = traceActionDetail(handle, callId, {
    ...options,
    maxChars: left
  })
  return { ...detail, causes }
}
