import type { TraceOutcome } from '@wdio/devtools-shared'
import type {
  ActionError,
  ActionNode,
  ActionStatus,
  ConsoleLine,
  NetworkRow,
  PageRequest
} from './types.js'

/** What `traceCompare` takes besides the two traces. */
export type TraceCompareRequest = Pick<PageRequest, 'maxChars'>

/** One trace's action at the divergence. */
export interface ComparedAction {
  callId: string
  title: string
  status?: Exclude<ActionStatus, 'passed'>
  error?: ActionError
}

/** One trace at the divergence: its action, and its console lines and requests from 2000 ms before the action started to 2000 ms after it ended. */
export interface ComparedSide {
  /** Absent when only the other trace ran an action here. */
  action?: ComparedAction
  /** Without an action of its own, the last action both traces ran before the divergence, which `console` and `network` are read around. */
  after?: string
  console: ConsoleLine[]
  network: NetworkRow[]
  /** The origin a request's URL leaves out when it starts with `/`. */
  origin?: string
  /** Lines and requests in the window left out to fit the budget. */
  omittedConsole?: number
  omittedNetwork?: number
}

/** What differs after the divergence, to the end of both traces. */
export interface DivergenceRest {
  /** Actions only one trace ran. */
  onlyA: number
  onlyB: number
  /** Lined-up actions that ended with another status. */
  statusChanged: number
  /** Lined-up actions with the same status whose errors differ. */
  errorChanged: number
}

/** Where two action lists first part, the last pair before it, and what differs after it. */
export interface FoundDivergence {
  a?: ActionNode
  b?: ActionNode
  after?: [ActionNode, ActionNode]
  /** Absent when too much differed to line up, so what follows is not counted. */
  rest?: DivergenceRest
}

/** The first place two traces part: an action only one ran, or a lined-up action that ended otherwise. */
export interface TraceDivergence {
  a: ComparedSide
  b: ComparedSide
  /** Absent with `restNotCounted`. */
  rest?: DivergenceRest
  /** Past the actions both traces start and end alike, too many differ to line up, so the actions they differ in are treated as one block and what follows the divergence is not counted. */
  restNotCounted?: true
}

export interface TraceComparison {
  outcome: { a: TraceOutcome; b: TraceOutcome }
  /** Top-level actions in each trace, and how many lined up by their action key; with `restNotCounted`, only those both traces start and end with. */
  actions: { a: number; b: number; aligned: number }
  /** Absent when every action lined up and ended alike. */
  divergence?: TraceDivergence
}
