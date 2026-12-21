import { traceOutcome } from '@wdio/devtools-shared'
import { clipsFor, errorOf } from './action-detail.js'
import { actionTree } from './action-list.js'
import { queryBudgetOf } from './budget.js'
import { shedEntries, widestFitting } from './compare-budget.js'
import type { FoundDivergence } from './compare-types.js'
import {
  ACTION_STATUS,
  MAX_LIST_TEXT_CHARS,
  MAX_TITLE_CHARS,
  MIN_QUERY_CHARS
} from './constants.js'
import { traceConsole } from './console.js'
import { firstDivergence } from './divergence.js'
import { traceNetwork } from './network.js'
import { traceStateOf, type TraceState } from './open-trace.js'
import type {
  ActionNode,
  ComparedAction,
  ComparedSide,
  TraceCompareRequest,
  TraceComparison,
  TraceDivergence,
  TraceHandle
} from './types.js'

type Listing = Omit<ComparedSide, 'action' | 'after'>

function comparedAction(
  state: TraceState,
  { action, status }: ActionNode,
  text: number
): ComparedAction {
  const clip = clipsFor(state)
  const { command } = action
  const error = errorOf(clip, command, text)
  return {
    callId: action.callId,
    title: clip.text(
      command.title ?? command.command,
      'title',
      Math.min(text, MAX_TITLE_CHARS)
    ),
    ...(status === ACTION_STATUS.PASSED ? {} : { status }),
    ...(error ? { error } : {})
  }
}

/** The first page of every console line and of the requests around an action, each at the whole budget, with what the page left out counted. */
function listingAround(
  handle: TraceHandle,
  callId: string | undefined,
  maxChars: number
): Listing {
  if (callId === undefined) {
    return { console: [], network: [] }
  }
  const lines = traceConsole(handle, {
    action: callId,
    levels: [],
    maxLineChars: MAX_LIST_TEXT_CHARS,
    maxChars
  })
  const requests = traceNetwork(handle, { action: callId, maxChars })
  const omittedConsole = lines.total - lines.items.length
  const omittedNetwork = requests.total - requests.items.length
  return {
    console: lines.items,
    network: requests.items,
    ...(requests.origin ? { origin: requests.origin } : {}),
    ...(omittedConsole ? { omittedConsole } : {}),
    ...(omittedNetwork ? { omittedNetwork } : {})
  }
}

interface Side {
  handle: TraceHandle
  state: TraceState
  own?: ActionNode
  after?: ActionNode
}

function sidesOf(
  [a, b]: readonly [TraceHandle, TraceHandle],
  found: FoundDivergence
): [Side, Side] {
  const side = (handle: TraceHandle, at: 0 | 1): Side => ({
    handle,
    state: traceStateOf(handle),
    own: at === 0 ? found.a : found.b,
    after: found.after?.[at]
  })
  return [side(a, 0), side(b, 1)]
}

/** The side's own action, or without one the action both sides ran last before the divergence. */
function ownPart(
  { state, own, after }: Side,
  text: number
): Pick<ComparedSide, 'action' | 'after'> {
  if (own) {
    return { action: comparedAction(state, own, text) }
  }
  return after ? { after: after.action.callId } : {}
}

// The divergence matters more than what surrounds it, so lines and requests are dropped before its own text is cut.
function divergenceWithin(
  sides: [Side, Side],
  counted: Pick<TraceDivergence, 'rest' | 'restNotCounted'>,
  budget: number
): TraceDivergence | undefined {
  const [a, b] = sides.map((side) => ({
    ...ownPart(side, MAX_LIST_TEXT_CHARS),
    ...listingAround(
      side.handle,
      (side.own ?? side.after)?.action.callId,
      Math.max(budget, MIN_QUERY_CHARS)
    )
  }))
  const whole: TraceDivergence = { a, b, ...counted }
  shedEntries([a, b], JSON.stringify(whole).length - budget)
  if (JSON.stringify(whole).length <= budget) {
    return whole
  }
  const cut = (text: number): TraceDivergence => ({
    a: { ...a, ...ownPart(sides[0], text) },
    b: { ...b, ...ownPart(sides[1], text) },
    ...counted
  })
  return widestFitting(cut, budget)
}

/** Lines two traces' top-level actions up by their action key and returns where they first part, each side's action and the console lines and requests around it, then what differs after it. */
export function traceCompare(
  a: TraceHandle,
  b: TraceHandle,
  request: TraceCompareRequest = {}
): TraceComparison {
  const budget = queryBudgetOf(request.maxChars)
  const [stateA, stateB] = [traceStateOf(a), traceStateOf(b)]
  const [treeA, treeB] = [actionTree(stateA.data), actionTree(stateB.data)]
  const { aligned, divergence } = firstDivergence(treeA, treeB)
  const head: TraceComparison = {
    outcome: { a: traceOutcome(stateA.data), b: traceOutcome(stateB.data) },
    actions: { a: treeA.length, b: treeB.length, aligned }
  }
  if (!divergence) {
    return head
  }
  // The head joins the divergence's object, so its braces are not paid for and the comma after it is.
  const left = budget - JSON.stringify(head).length
  const fitted = divergenceWithin(
    sidesOf([a, b], divergence),
    divergence.rest ? { rest: divergence.rest } : { restNotCounted: true },
    left - ',"divergence":'.length
  )
  if (!fitted) {
    throw new Error(
      `The divergence cannot fit in maxChars ${budget}, even with its text cut to one character: pass a larger maxChars`
    )
  }
  return { ...head, divergence: fitted }
}
