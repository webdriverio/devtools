import { actionKey } from '@wdio/devtools-trace/action-key'
import { alignByKey, type KeyedStep } from '@wdio/devtools-trace/key-alignment'
import { ownFailure } from './actions.js'
import type { FoundDivergence } from './compare-types.js'
import type { ActionNode, DivergenceRest } from './types.js'

/** A pair of lined-up actions, or the actions only one side ran between two pairs. */
interface Step {
  a: ActionNode[]
  b: ActionNode[]
  paired: boolean
}

function stepOf(step: KeyedStep<ActionNode>): Step {
  return 'pair' in step
    ? { a: [step.pair[0]], b: [step.pair[1]], paired: true }
    : { a: step.hunk.a, b: step.hunk.b, paired: false }
}

// Numbers are masked so a timeout's measured duration or a fresh id is no difference.
const errorShape = (node: ActionNode) =>
  ownFailure(node.action.command)?.replace(/\d+/g, '#')

type Difference = 'only' | 'statusChanged' | 'errorChanged'

function differs({ a, b, paired }: Step): Difference | undefined {
  if (!paired) {
    return 'only'
  }
  if (a[0].status !== b[0].status) {
    return 'statusChanged'
  }
  return errorShape(a[0]) === errorShape(b[0]) ? undefined : 'errorChanged'
}

function restAfter(steps: readonly Step[], from: Step): DivergenceRest {
  const rest = {
    onlyA: Math.max(0, from.a.length - 1),
    onlyB: Math.max(0, from.b.length - 1),
    statusChanged: 0,
    errorChanged: 0
  }
  for (const step of steps) {
    const kind = differs(step)
    if (kind === 'only') {
      rest.onlyA += step.a.length
      rest.onlyB += step.b.length
    } else if (kind) {
      rest[kind]++
    }
  }
  return rest
}

/** Lines the top-level actions up by their action key and walks them in order to the first action only one side ran, or the first pair whose status or error differs. */
export function firstDivergence(
  a: readonly ActionNode[],
  b: readonly ActionNode[]
): { aligned: number; divergence?: FoundDivergence } {
  const alignment = alignByKey(a, b, (node) => actionKey(node.action.command))
  const steps = alignment.steps.map(stepOf)
  const at = steps.findIndex((step) => differs(step) !== undefined)
  const aligned = alignment.pairs.length
  if (at < 0) {
    return { aligned }
  }
  const step = steps[at]
  const before = steps
    .slice(0, at)
    .reverse()
    .find((s) => s.paired)
  return {
    aligned,
    divergence: {
      ...(step.a.length ? { a: step.a[0] } : {}),
      ...(step.b.length ? { b: step.b[0] } : {}),
      ...(before ? { after: [before.a[0], before.b[0]] } : {}),
      ...(alignment.capped
        ? {}
        : { rest: restAfter(steps.slice(at + 1), step) })
    }
  }
}
