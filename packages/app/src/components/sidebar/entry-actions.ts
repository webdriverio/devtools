// Which tree row each action belongs to, so a test's actions are listed under the test itself.

import type { CommandLog } from '@wdio/devtools-shared'
import type { TestEntry } from './types.js'
import { stepDurations } from '../workbench/actionItems/duration.js'
import {
  visibleMutations,
  type TimelineEntry
} from '../workbench/live-action-rows.js'

/** One row's actions, timed against the whole run so offsets and durations read as in a single list. */
export interface ActionScope {
  commands: CommandLog[]
  mutations: TraceMutation[]
  /** Wall clock the run's offsets are measured from. */
  start?: number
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

/** The tree's rows in depth-first order, each with its depth, its time window and where its subtree ends. */
interface RowIndex {
  rows: {
    uid: string
    depth: number
    start?: number
    end: number
    subtreeEnd: number
    /** When the first of its children started: its own actions after this ran after them. */
    childrenStart: number
  }[]
  at: Map<string, number>
}

function indexRows(entries: readonly TestEntry[]): RowIndex {
  const index: RowIndex = { rows: [], at: new Map() }
  const walk = (level: readonly TestEntry[], depth: number) => {
    for (const entry of level) {
      const row = {
        uid: entry.uid,
        depth,
        start: entry.start,
        end: entry.end ?? Number.POSITIVE_INFINITY,
        subtreeEnd: 0,
        childrenStart: Math.min(
          ...entry.children.map(
            (child) => child.start ?? Number.POSITIVE_INFINITY
          )
        )
      }
      index.at.set(entry.uid, index.rows.length)
      index.rows.push(row)
      walk(entry.children, depth + 1)
      row.subtreeEnd = index.rows.length
    }
  }
  walk(entries, 0)
  return index
}

/** Where a command started, which places it in time. */
const startOf = (command: CommandLog) => command.startTime ?? command.timestamp

/** Children run inside their row's window, so a row that misses `first`..`last` is skipped with its subtree. */
function deepestHolding(
  index: RowIndex,
  first: number,
  last: number,
  from = 0,
  to = index.rows.length
): number | undefined {
  let found: number | undefined
  for (let i = from; i < to; i++) {
    const row = index.rows[i]
    if (row.start === undefined) {
      continue
    }
    if (first < row.start || last > row.end) {
      i = row.subtreeEnd - 1
      continue
    }
    const best = found === undefined ? undefined : index.rows[found]
    if (
      !best ||
      row.depth > best.depth ||
      (row.depth === best.depth && row.start >= (best.start ?? 0))
    ) {
      found = i
    }
  }
  return found
}

/** When the commands naming each test started first and last: the span that test ran over. */
function spansOf(commands: readonly CommandLog[]) {
  const spans = new Map<string, { first: number; last: number }>()
  for (const command of commands) {
    if (!command.testUid) {
      continue
    }
    const at = startOf(command)
    const span = spans.get(command.testUid)
    spans.set(command.testUid, {
      first: Math.min(span?.first ?? at, at),
      last: Math.max(span?.last ?? at, at)
    })
  }
  return spans
}

/** A test named another way is anchored to the row holding all its commands, so a parallel worker's rows are not picked. */
function timePlacer(index: RowIndex, commands: readonly CommandLog[]) {
  const spans = spansOf(commands)
  const anchors = new Map<string, number | undefined>()
  const anchorOf = (testUid: string): number | undefined => {
    if (!anchors.has(testUid)) {
      const named = index.at.get(testUid)
      const span = spans.get(testUid)
      anchors.set(
        testUid,
        named ?? (span && deepestHolding(index, span.first, span.last))
      )
    }
    return anchors.get(testUid)
  }
  return (command: CommandLog): string | undefined => {
    const time = startOf(command)
    const anchor = command.testUid ? anchorOf(command.testUid) : undefined
    if (anchor === undefined) {
      const row = deepestHolding(index, time, time)
      return row === undefined ? undefined : index.rows[row].uid
    }
    const row = deepestHolding(
      index,
      time,
      time,
      anchor,
      index.rows[anchor].subtreeEnd
    )
    // Outside every window of the test's rows (a hook after its last step ended): the test's own row.
    return index.rows[row ?? anchor].uid
  }
}

/** By uid where the tree has it, else by time: WebdriverIO's Cucumber names a test differently from its row. */
function ownerResolver(index: RowIndex, commands: CommandLog[]) {
  const byId = new Map<number, CommandLog>()
  for (const command of commands) {
    if (typeof command.id === 'number' && !byId.has(command.id)) {
      byId.set(command.id, command)
    }
  }
  const byTime = timePlacer(index, commands)
  const owners = new Map<CommandLog, string | undefined>()
  const ownerOf = (
    command: CommandLog,
    seen = new Set<CommandLog>()
  ): string | undefined => {
    if (owners.has(command)) {
      return owners.get(command)
    }
    const parent =
      command.parentId === undefined ? undefined : byId.get(command.parentId)
    let owner: string | undefined
    // Only within one test: parallel workers number their rows separately, so an id can repeat across tests.
    if (
      parent &&
      parent !== command &&
      parent.testUid === command.testUid &&
      !seen.has(parent)
    ) {
      seen.add(command)
      owner = ownerOf(parent, seen)
    } else if (command.stepUid && index.at.has(command.stepUid)) {
      owner = command.stepUid
    } else {
      owner = byTime(command)
    }
    owners.set(command, owner)
    return owner
  }
  return ownerOf
}

/** The uid of the tree row `command` is listed under, as the tree places it; `commands` lets a nested row follow its parent. */
export function rowOfCommand(
  command: CommandLog,
  entries: readonly TestEntry[],
  commands: readonly CommandLog[] = [command]
): string | undefined {
  return ownerResolver(indexRows(entries), [...commands])(command)
}

/** Index of the first command that ended at or after `timestamp`, in commands sorted by time. */
function firstEndingAtOrAfter(sorted: CommandLog[], timestamp: number): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (sorted[mid].timestamp < timestamp) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return low
}

/** A document load names no test, so it goes with the command running when it happened (a `url` ends after its page). */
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
  const start = timeline[0]?.timestamp
  const scope = (): ActionScope => ({
    commands: [],
    mutations: [],
    start,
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
  for (const [load, command] of loadOwners(loads, commands)) {
    scopeOf(command ? ownerOf(command) : undefined).mutations.push(load)
  }
  return {
    byUid,
    afterChildren: splitAroundChildren(byUid, index, scope),
    unassigned
  }
}

/** Each document load with the command running when it happened: the first to end after it, else the last one. */
function loadOwners(
  loads: readonly TraceMutation[],
  commands: readonly CommandLog[]
): [TraceMutation, CommandLog | undefined][] {
  const sorted = [...commands].sort((a, b) => a.timestamp - b.timestamp)
  return loads.map((load) => [
    load,
    sorted[
      Math.min(firstEndingAtOrAfter(sorted, load.timestamp), sorted.length - 1)
    ]
  ])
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
