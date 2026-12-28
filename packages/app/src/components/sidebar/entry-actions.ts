// Which tree row each action belongs to, so a test's actions are listed under the test itself.

import {
  besideWorkersOf,
  indexRows,
  ownerResolver,
  workerOf,
  type CommandLog,
  type RowIndex
} from '@wdio/devtools-shared'
import type { TestEntry } from './types.js'
import { stepDurations } from '../workbench/actionItems/duration.js'
import {
  visibleMutations,
  type TimelineEntry
} from '../workbench/live-action-rows.js'

/** One row's actions, with durations measured across the whole run. */
export interface ActionScope {
  commands: CommandLog[]
  mutations: TraceMutation[]
  /** Gap to the next action anywhere in the run: the duration of a row that has no span of its own. */
  gapOf: ReadonlyMap<TimelineEntry, number | undefined>
  /** The whole run's rows in time order, one array every scope shares: what playback picks its current action from. */
  timeline: readonly TimelineEntry[]
}

export interface ActionsByEntry {
  /** By the uid of the tree row the actions belong to; a row with children holds here only those that ran before them. */
  byUid: Map<string, ActionScope>
  /** A row's actions that ran after its children started, such as an `after` hook's: listed below them. */
  afterChildren: Map<string, ActionScope>
  /** Actions of no row the tree holds: a test it never reported, or none at all. */
  unassigned: ActionScope
}

/** The uid of the tree row `command` is listed under, as the tree places it; `commands` lets a nested row follow its parent. */
export function rowOfCommand(
  command: CommandLog,
  entries: readonly TestEntry[],
  commands: readonly CommandLog[] = [command]
): string | undefined {
  return ownerResolver(indexRows(entries), [...commands])(command)
}

const startOf = (command: CommandLog) => command.startTime ?? command.timestamp

/** The last of `byStart` to have started by `timestamp`: what led to anything recorded then. Before them all, the first. */
function startedBy(
  byStart: readonly CommandLog[],
  timestamp: number
): CommandLog | undefined {
  let low = 0
  let high = byStart.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (startOf(byStart[mid]) <= timestamp) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  const next = byStart[low]
  // One that only says when it ended may have been running already.
  return next && (low === 0 || next.startTime === undefined)
    ? next
    : byStart[low - 1]
}

/** A document load names no test, so it goes with the command that led to it. */
export function actionsByEntry(
  commands: readonly CommandLog[],
  mutations: readonly TraceMutation[],
  entries: readonly TestEntry[]
): ActionsByEntry {
  const loads = visibleMutations(mutations)
  const timeline: TimelineEntry[] = [...loads, ...commands].sort(
    (a, b) => a.timestamp - b.timestamp
  )
  const gaps = stepDurations(timeline.map((entry) => entry.timestamp))
  const gapOf = new Map(timeline.map((entry, i) => [entry, gaps[i]]))
  const scope = (): ActionScope => ({
    commands: [],
    mutations: [],
    gapOf,
    timeline
  })
  const byUid = new Map<string, ActionScope>()
  const unassigned = scope()
  const scopeOf = (owner: string | undefined): ActionScope => {
    if (owner === undefined) {
      return unassigned
    }
    const found = byUid.get(owner) ?? scope()
    byUid.set(owner, found)
    return found
  }

  const index = indexRows(entries)
  const ownerOf = ownerResolver(index, [...commands])
  for (const command of commands) {
    scopeOf(ownerOf(command)).commands.push(command)
  }
  const commandOf = commandFinder(commands)
  for (const load of loads) {
    const command = commandOf(load)
    scopeOf(command && ownerOf(command)).mutations.push(load)
  }
  return {
    byUid,
    afterChildren: splitAroundChildren(byUid, index, scope),
    unassigned
  }
}

/** Finds the command a row was recorded under: its own worker's, since parallel tests overlap in time. */
export function commandFinder(
  commands: readonly CommandLog[]
): (row: { timestamp: number }) => CommandLog | undefined {
  const byStart = [...commands].sort((a, b) => startOf(a) - startOf(b))
  const byWorker = new Map<number | undefined, CommandLog[]>()
  return (row) => {
    const worker = workerOf(row)
    const own = byWorker.get(worker) ?? byStart.filter(besideWorkersOf([row]))
    byWorker.set(worker, own)
    return startedBy(own, row.timestamp)
  }
}

/** Moves the actions a row ran after its children started (an `after` hook's) out of its scope, into one listed below them. */
function splitAroundChildren(
  byUid: Map<string, ActionScope>,
  index: RowIndex,
  scope: () => ActionScope
): Map<string, ActionScope> {
  const afterChildren = new Map<string, ActionScope>()
  for (const [uid, own] of byUid) {
    const at = index.rows[index.at.get(uid) ?? -1]?.childrenStart
    if (at === undefined || at === Number.POSITIVE_INFINITY) {
      continue
    }
    const ranBefore = (entry: TimelineEntry) =>
      (('startTime' in entry && entry.startTime) || entry.timestamp) < at
    const after = scope()
    after.commands = own.commands.filter((entry) => !ranBefore(entry))
    after.mutations = own.mutations.filter((entry) => !ranBefore(entry))
    own.commands = own.commands.filter(ranBefore)
    own.mutations = own.mutations.filter(ranBefore)
    afterChildren.set(uid, after)
  }
  return afterChildren
}

/** Whether a scope holds any row to render. */
export function hasActions(
  scope: ActionScope | undefined
): scope is ActionScope {
  return Boolean(scope && (scope.commands.length || scope.mutations.length))
}

/** Same scopes while the run is unchanged, so selecting or filtering re-renders no action list. */
export function cachedActionsByEntry() {
  let last: { inputs: unknown[]; result: ActionsByEntry } | undefined
  return (
    commands: readonly CommandLog[] | undefined,
    mutations: readonly TraceMutation[] | undefined,
    tree: unknown,
    entries: () => readonly TestEntry[]
  ): ActionsByEntry => {
    const inputs = [commands, mutations, tree]
    if (!last || inputs.some((input, i) => input !== last?.inputs[i])) {
      last = {
        inputs,
        result: actionsByEntry(commands ?? [], mutations ?? [], entries())
      }
    }
    return last.result
  }
}

/** The actions of no row split at the first one that has a row: those before are listed above the tree, the rest below it. */
export function splitUnassigned(
  actions: ActionsByEntry
): [ActionScope, ActionScope] {
  let first = Number.POSITIVE_INFINITY
  for (const scope of actions.byUid.values()) {
    for (const entry of [...scope.commands, ...scope.mutations]) {
      first = Math.min(first, entry.timestamp)
    }
  }
  const { unassigned } = actions
  const before = (entry: TimelineEntry) => entry.timestamp <= first
  return [
    {
      ...unassigned,
      commands: unassigned.commands.filter(before),
      mutations: unassigned.mutations.filter(before)
    },
    {
      ...unassigned,
      commands: unassigned.commands.filter((entry) => !before(entry)),
      mutations: unassigned.mutations.filter((entry) => !before(entry))
    }
  ]
}
