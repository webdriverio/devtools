// What an action event says it was given, and the title made of it.

import type { CommandLog } from '@wdio/devtools-shared'
import {
  ASSERT_ACTION_CLASS,
  collapsedAssertResult,
  FILL_METHODS,
  formatActionTitle,
  openedAddress,
  type TraceAction
} from '@wdio/devtools-shared'

/** The action's arguments from its locator on; Nightwatch takes the locator strategy before it. */
function argsOf(
  action: TraceAction,
  { args, selector }: CommandLog
): unknown[] {
  const at =
    action.class === 'Element' && selector ? args.indexOf(selector) : -1
  return at > 0 ? args.slice(at) : args
}

// Assert params: a collapsed result's actual/expected win over the positional
// args, which are only right for node:assert-style `[actual, expected]` calls.
// Otherwise node:assert positional order (actual, expected, message?),
// plus a numeric echo of the raw args so the reader's paramsToArgs inverse
// reconstructs the original arg list without assert-specific knowledge.
function buildAssertParams(cmd: CommandLog): Record<string, unknown> {
  const params: Record<string, unknown> = Object.fromEntries(
    cmd.args.map((arg, index) => [String(index), arg])
  )
  const [actual, expected, message] = cmd.args
  const collapsed = collapsedAssertResult(cmd.result)
  const semantic = {
    actual: collapsed?.actual ?? actual,
    expected: collapsed?.expected ?? expected,
    message: collapsed?.message ?? message
  }
  for (const [key, value] of Object.entries(semantic)) {
    if (value !== undefined) {
      params[key] = value
    }
  }
  return params
}

// Semantic params from positional args (selector/value/url), falling back to
// index keys; the reader's paramsToArgs is the inverse.
function buildActionParams(
  action: TraceAction,
  cmd: CommandLog
): Record<string, unknown> {
  const rawArgs = argsOf(action, cmd)
  const url = rawArgs.length === 1 ? openedAddress(cmd) : undefined
  if (url !== undefined) {
    return { url }
  }
  const isValueMethod = FILL_METHODS.has(action.method)
  if (action.class === 'Element' && isValueMethod && rawArgs.length >= 2) {
    return { selector: rawArgs[0], value: rawArgs[1] }
  }
  if (action.class === 'Element' && isValueMethod && rawArgs.length === 1) {
    return { value: rawArgs[0] }
  }
  if (
    action.class === 'Element' &&
    rawArgs.length === 1 &&
    typeof rawArgs[0] === 'string'
  ) {
    return { selector: rawArgs[0] }
  }
  if (rawArgs.length === 1 && typeof rawArgs[0] === 'string') {
    return { url: rawArgs[0] }
  }
  return Object.fromEntries(rawArgs.map((a, i) => [String(i), a]))
}

export function buildParamsAndTitle(
  action: TraceAction,
  cmd: CommandLog
): { params: Record<string, unknown>; title: string } {
  const isAssert = action.class === ASSERT_ACTION_CLASS
  const params = isAssert
    ? buildAssertParams(cmd)
    : buildActionParams(action, cmd)
  // The element this command targeted, under a key distinct from `selector` so
  // it never feeds `paramsToArgs`: it lets the reader restore CommandLog.selector
  // for the player's overlay even when args carry an assertion's expected value.
  if (cmd.selector && params.locator === undefined) {
    params.locator = cmd.selector
  }
  return {
    params,
    title: formatActionTitle(
      action,
      argsOf(action, cmd),
      params,
      isAssert ? cmd.command : undefined
    )
  }
}
