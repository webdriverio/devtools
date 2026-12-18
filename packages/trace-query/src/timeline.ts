import type { TracePlayerData } from '@wdio/devtools-shared'
import { rangeAround } from './action-window.js'
import { actionTree, toRow } from './action-list.js'
import { ranDuring } from './actions.js'
import { fitted, itemBudgetBeside, pageWith, queryBudgetOf } from './budget.js'
import { toLine } from './console.js'
import { consoleText } from './console-text.js'
import { MAX_LIST_TEXT_CHARS, PAGE_SCOPE } from './constants.js'
import { listedRow, originOf, overlaps } from './network.js'
import { traceStateOf, type TraceState } from './open-trace.js'
import type {
  TimelineEntry,
  TimelinePage,
  TimelineQuery,
  TimeRange,
  TraceHandle
} from './types.js'

/** An entry at its absolute time, built with its text cut to what the page leaves it. */
interface TimedEntry {
  at: number
  build: (cut: number) => TimelineEntry
}

/** A window in ms from the trace's start, for actions as `traceActions` reads one, and on the wall clock, for console lines and requests as their own queries read one. */
interface TimelineWindow {
  ms: TimeRange
  wall: TimeRange
}

function finiteMs(name: string, value: number | undefined): number | undefined {
  if (value !== undefined && !Number.isFinite(value)) {
    throw new Error(`${name} must be a finite number, got ${value}`)
  }
  return value
}

function windowOf(
  data: TracePlayerData,
  query: TimelineQuery
): TimelineWindow | undefined {
  const start = data.startTime
  if (query.fromMs === undefined && query.toMs === undefined) {
    const wall = rangeAround(data, query)
    return (
      wall && { wall, ms: { from: wall.from - start, to: wall.to - start } }
    )
  }
  if (query.action !== undefined || query.windowMs !== undefined) {
    throw new Error(
      'Give either fromMs and toMs or an action with windowMs, not both'
    )
  }
  const from = finiteMs('fromMs', query.fromMs) ?? -Infinity
  const to = finiteMs('toMs', query.toMs) ?? Infinity
  if (from > to) {
    throw new Error(`fromMs ${from} is after toMs ${to}`)
  }
  return { ms: { from, to }, wall: { from: start + from, to: start + to } }
}

function timedEntries(
  state: TraceState,
  window: TimelineWindow | undefined,
  origin: string | undefined
): TimedEntry[] {
  const { data } = state
  const actions = actionTree(data)
    .filter(
      ({ action }) => !window || ranDuring(action, window.ms.from, window.ms.to)
    )
    .map((node) => ({
      at: node.action.command.startTime ?? node.action.command.timestamp,
      build: (cut: number): TimelineEntry => ({
        kind: 'action',
        ...toRow(state, { ...node, children: [] }, cut)
      })
    }))
  const range = window?.wall
  const lines = data.trace.consoleLogs
    .filter(
      (log) =>
        !range || (log.timestamp >= range.from && log.timestamp <= range.to)
    )
    .map((log) => {
      const text = consoleText(log)
      return {
        at: log.timestamp,
        build: (cut: number): TimelineEntry => ({
          kind: 'console',
          ...toLine(state, log, text, cut)
        })
      }
    })
  const requests = data.trace.networkRequests
    .filter((request) => overlaps(request, range))
    .map((request) => ({
      at: request.startTime,
      build: (cut: number): TimelineEntry => ({
        kind: 'request',
        ...listedRow(state, request, origin, cut)
      })
    }))
  return [...actions, ...lines, ...requests].sort((a, b) => a.at - b.at)
}

/** Top-level actions, console lines and requests in one time-ordered list, for the whole trace, a window in ms from its start, or the time around an action. */
export function traceTimeline(
  handle: TraceHandle,
  query: TimelineQuery = {}
): TimelinePage {
  queryBudgetOf(query.maxChars)
  const state = traceStateOf(handle)
  const window = windowOf(state.data, query)
  const { origin, field } = originOf(state)
  const timed = timedEntries(state, window, origin)
  const scope = JSON.stringify([
    PAGE_SCOPE.TIMELINE,
    query.fromMs,
    query.toMs,
    query.action,
    query.windowMs
  ])
  const budget = itemBudgetBeside(timed.length, query, scope, field)
  const entries = timed.map(({ build }) =>
    fitted(build, MAX_LIST_TEXT_CHARS, budget)
  )
  return pageWith(entries, query, { scope }, field)
}
