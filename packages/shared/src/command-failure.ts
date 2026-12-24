// One definition of a failed command row, shared by the trace exporter and the conformance comparison.

import { mapCommandToAction } from './action-mapping.js'
import { nestCommands, type CommandNode } from './command-tree.js'
import {
  ASSERT_ACTION_CLASS,
  isWaitAction,
  type TraceAction
} from './trace-actions.js'
import type { CollapsedAssertResult, CommandLog } from './types.js'

/** The collapsed `{passed, actual, expected}` result an assertion row carries, when it carries one. */
export function collapsedAssertResult(
  result: unknown
): CollapsedAssertResult | undefined {
  if (typeof result === 'object' && result !== null && 'passed' in result) {
    return result as CollapsedAssertResult
  }
  return undefined
}

/** Why a row failed: its `error`, a collapsed result with `passed: false`, or a wait that resolved `false`; undefined when it did not fail. */
export function commandFailure(
  cmd: CommandLog,
  action: TraceAction
): { message: string } | undefined {
  if (cmd.error) {
    return errorFailure(cmd.error)
  }
  const collapsed = collapsedAssertResult(cmd.result)
  if (collapsed && collapsed.passed === false) {
    const isAssert = action.class === ASSERT_ACTION_CLASS
    return {
      message: String(
        collapsed.message ??
          (isAssert ? 'Assertion failed' : `${cmd.command} failed`)
      )
    }
  }
  // Nightwatch hands a timed-out waitForElement* callback only `false`; scoped to waits since a boolean read may legitimately be false.
  if (cmd.result === false && isWaitAction(action)) {
    const target = cmd.selector ?? cmd.args?.find((a) => typeof a === 'string')
    return {
      message: target
        ? `${cmd.command} timed out waiting for ${String(target)}`
        : `${cmd.command} timed out`
    }
  }
  return undefined
}

function errorFailure(error: NonNullable<CommandLog['error']>): {
  message: string
} {
  return { message: (error as { message?: string }).message ?? String(error) }
}

/** Why a row failed on its own, whatever the row that issued it did; `effectiveFailure` is the rule that counts. */
export function rowFailure(cmd: CommandLog): { message: string } | undefined {
  const action = mapCommandToAction(cmd.command)
  if (action) {
    return commandFailure(cmd, action)
  }
  return cmd.error ? errorFailure(cmd.error) : undefined
}

/** Failed rows issued, at any depth, under a row that has not failed (a wait that passed, or is still running): polls it retried past. */
export function retriedRows<T extends CommandLog>(
  commands: readonly T[]
): Set<T> {
  const retried = new Set<T>()
  const walk = (nodes: CommandNode<T>[], underPassing: boolean) => {
    for (const { command, children } of nodes) {
      const failed = Boolean(rowFailure(command))
      if (underPassing && failed) {
        retried.add(command)
      }
      walk(children, underPassing || !failed)
    }
  }
  walk(nestCommands(commands), false)
  return retried
}

/** Why a row counts as failed: its own failure, unless a row that issued it passed, which makes it an expected poll. */
export function effectiveFailure<T extends CommandLog>(
  cmd: T,
  retried: ReadonlySet<T>
): { message: string } | undefined {
  return retried.has(cmd) ? undefined : rowFailure(cmd)
}
