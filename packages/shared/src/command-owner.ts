// Which row of a test tree each command belongs to. The dashboard's tree and the backend's live run place commands by this one rule.

import type { CommandLog } from './types.js'

/** What placing needs of a tree row: a suite, a test or a step. */
export interface TreeRow {
  uid: string
  start?: number
  end?: number
  children: readonly TreeRow[]
}

/** The tree's rows in depth-first order, each with its depth, its time window and where its subtree ends. */
export interface RowIndex {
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

export function indexRows(entries: readonly TreeRow[]): RowIndex {
  const index: RowIndex = { rows: [], at: new Map() }
  const walk = (level: readonly TreeRow[], depth: number) => {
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
export function ownerResolver(index: RowIndex, commands: CommandLog[]) {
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
