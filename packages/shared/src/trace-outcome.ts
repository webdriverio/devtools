// A zip records no test state, so the player and the trace query library both read a test's outcome from its rows.

import { effectiveFailure, retriedRows } from './command-failure.js'
import type {
  TraceActionChild,
  TraceActionGroupNode,
  TracePlayerData
} from './trace-player.js'
import type { CommandLog, TraceLog } from './types.js'

/** A failed action or step, actions and none failed, or none at all. */
export const TRACE_OUTCOME = {
  PASSED: 'passed',
  FAILED: 'failed',
  UNKNOWN: 'unknown'
} as const

export type TraceOutcome = (typeof TRACE_OUTCOME)[keyof typeof TRACE_OUTCOME]

function anyGroupFailed(children: readonly TraceActionChild[]): boolean {
  return children.some(
    (child) =>
      'group' in child &&
      (child.group.failed || anyGroupFailed(child.group.children))
  )
}

function outcomeOf(failed: boolean, hasActions: boolean): TraceOutcome {
  if (failed) {
    return TRACE_OUTCOME.FAILED
  }
  return hasActions ? TRACE_OUTCOME.PASSED : TRACE_OUTCOME.UNKNOWN
}

/** The `trace.commands` positions of every row in a tree, rows a wait issued included. */
export function commandIndicesIn(
  children: readonly TraceActionChild[]
): number[] {
  return children.flatMap((child) =>
    'group' in child
      ? commandIndicesIn(child.group.children)
      : [child.commandIndex, ...commandIndicesIn(child.children ?? [])]
  )
}

/** A step whose own end carried an error. */
export type FailedStep = TraceActionGroupNode & { error: string }

/** The groups directly under a branch of the action tree. */
export function stepsIn(
  children: readonly TraceActionChild[]
): TraceActionGroupNode[] {
  return children.flatMap((child) => ('group' in child ? [child.group] : []))
}

/** Every group of the action tree, each before the ones inside it. */
export function allSteps(
  children: readonly TraceActionChild[]
): TraceActionGroupNode[] {
  return stepsIn(children).flatMap((step) => [step, ...allSteps(step.children)])
}

/** The innermost steps whose own end carried an error that no failed row under them explains, such as a failing hook; `retried` is `retriedRows` over every command. */
export function stepsFailedOnTheirOwn(
  groups: readonly TraceActionChild[],
  commands: readonly CommandLog[],
  retried: ReadonlySet<CommandLog>
): FailedStep[] {
  const unexplained = allSteps(groups).filter(
    (step): step is FailedStep =>
      step.error !== undefined &&
      !commandIndicesIn(step.children).some((index) =>
        effectiveFailure(commands[index], retried)
      )
  )
  const listed = new Set<TraceActionGroupNode>(unexplained)
  // A wrapper step and the step inside it can both carry one error; the innermost names where it happened.
  return unexplained.filter(
    (step) => !allSteps(step.children).some((inner) => listed.has(inner))
  )
}

/** A failed step in the shape of a row, so that what was recorded around it can explain it. */
export function failedStepRow({
  callId,
  error,
  endTime
}: FailedStep): CommandLog {
  return {
    command: '',
    args: [],
    stepUid: callId,
    error: { name: 'Error', message: error },
    timestamp: endTime
  }
}

export function traceOutcome(data: {
  trace: Pick<TraceLog, 'commands'>
  groups?: TracePlayerData['groups']
}): TraceOutcome {
  const { commands } = data.trace
  const retried = retriedRows(commands)
  return outcomeOf(
    commands.some((command) => effectiveFailure(command, retried)) ||
      anyGroupFailed(data.groups ?? []),
    commands.length > 0
  )
}

/** One step of the action tree (a suite, a test) by the same rule; `retried` is `retriedRows` over every command. */
export function stepOutcome(
  step: TraceActionGroupNode,
  commands: readonly CommandLog[],
  retried: ReadonlySet<CommandLog>
): TraceOutcome {
  const indices = commandIndicesIn(step.children)
  return outcomeOf(
    Boolean(step.failed) ||
      anyGroupFailed(step.children) ||
      indices.some((index) => effectiveFailure(commands[index], retried)),
    indices.length > 0
  )
}
