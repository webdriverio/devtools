/**
 * The page each row of a live run left behind, as accessibility text. A trace
 * records it with every action; a live run does not, so the driver is not asked
 * for it, and it is rebuilt here from the page changes the dashboard replays.
 */

import { setImmediate } from 'node:timers/promises'

import logger from '@wdio/logger'
import {
  besideWorkersOf,
  workerOf,
  type CommandLog
} from '@wdio/devtools-shared'
import { actionResolver } from '@wdio/devtools-trace/ending-lookups'
import { ReplayedPage } from '@wdio/devtools-trace/replayed-page'

import type { ActiveRun } from './baseline/types.js'
import { testMetadataFromNodes } from './trace-export.js'

const log = logger('@wdio/devtools-backend')

type Stream = Pick<ActiveRun, 'commands' | 'mutations'>

const startOf = (row: CommandLog) => row.startTime ?? row.timestamp

/** Elements the texts of one answer may walk, about two seconds' work: each text walks its whole page. */
const MAX_WALKED_ELEMENTS = 200_000

/** Elements counted to share those out; past them, a page counts as large as the last one counted. */
const MAX_COUNTED_ELEMENTS = 2_000_000
/** Elements counted before the backend serves the live run again. */
const COUNTED_AT_ONCE = 50_000

/** The rows that share one state of the page, reached by applying the mutations before `until`. */
interface PageState {
  rows: CommandLog[]
  until: number
  elements: number
}

const inOrder = (rows: readonly CommandLog[]): CommandLog[] =>
  [...rows].sort(
    (a, b) => startOf(a) - startOf(b) || (a.sequence ?? 0) - (b.sequence ?? 0)
  )

/** When a row's test ended, after which another test may have changed the page without a command; an end stamped before the row is none. */
function testEndOf(row: CommandLog, nodes: ActiveRun['nodes']): number {
  const end = row.testUid ? nodes.get(row.testUid)?.end : undefined
  return end !== undefined && end >= row.timestamp ? end + 1 : Infinity
}

/** When each row's page is read: as the next row after it starts, or its test ends, so a click shows where it led and a wait what it ended on. */
function pageReads(
  { commands }: Stream,
  nodes: ActiveRun['nodes']
): { row: CommandLog; until: number }[] {
  const rows = inOrder(commands)
  return rows
    .map((row, at) => {
      // The rows a wait issued start within it, and are not next.
      let next = at + 1
      while (next < rows.length && startOf(rows[next]!) < row.timestamp) {
        next++
      }
      const nextStart = rows[next] ? startOf(rows[next]!) : Infinity
      return { row, until: Math.min(nextStart, testEndOf(row, nodes)) }
    })
    .sort((a, b) => a.until - b.until)
}

async function pageStates(
  stream: Stream,
  nodes: ActiveRun['nodes'],
  wanted: ReadonlySet<CommandLog>
): Promise<PageState[]> {
  const page = new ReplayedPage()
  const states: PageState[] = []
  let applied = 0
  let changed = true
  let elements = 0
  let counted = 0
  let sincePause = 0
  for (const { row, until } of pageReads(stream, nodes)) {
    const from = applied
    applied = applyUntil(page, stream.mutations, applied, until)
    changed ||= applied > from
    if (!wanted.has(row)) {
      continue
    }
    if (changed) {
      if (counted < MAX_COUNTED_ELEMENTS) {
        elements = page.countElements()
        counted += elements
        sincePause += elements
      }
      states.push({ rows: [], until, elements })
      changed = false
      if (sincePause > COUNTED_AT_ONCE) {
        sincePause = 0
        await setImmediate()
      }
    }
    states[states.length - 1]!.rows.push(row)
  }
  return states
}

function applyUntil(
  page: ReplayedPage,
  mutations: Stream['mutations'],
  from: number,
  until: number
): number {
  let at = from
  while (at < mutations.length && mutations[at]!.timestamp < until) {
    page.apply(mutations[at++]!)
  }
  return at
}

/** What `budget` elements buy: the pages of failures first, then the latest ones; always one. */
function affordable(
  states: readonly PageState[],
  budget: number
): Set<PageState> {
  const failed = (state: PageState) => state.rows.some((row) => row.error)
  const bought = new Set<PageState>()
  let left = budget
  for (const state of [
    ...states.filter(failed),
    ...states.filter((state) => !failed(state)).reverse()
  ]) {
    if (bought.size && state.elements > left) {
      break
    }
    bought.add(state)
    left -= state.elements
  }
  return bought
}

/** One worker's page texts. Lets the backend serve a live run between two of them. */
async function workerPageTexts(
  stream: Stream,
  nodes: ActiveRun['nodes'],
  wanted: ReadonlySet<CommandLog>,
  texts: Map<CommandLog, string>,
  budget: number
): Promise<void> {
  const page = new ReplayedPage()
  const states = await pageStates(stream, nodes, wanted)
  const bought = affordable(states, budget)
  let applied = 0
  for (const state of states) {
    applied = applyUntil(page, stream.mutations, applied, state.until)
    const text = bought.has(state) && page.text()
    if (text) {
      state.rows.forEach((row) => texts.set(row, text))
      await setImmediate()
    }
  }
}

/** The run as it is now: a row that arrives later is in none of its lists. */
function copyOf(run: Readonly<ActiveRun>): ActiveRun {
  return {
    ...run,
    commands: [...run.commands],
    consoleLogs: [...run.consoleLogs],
    networkRequests: [...run.networkRequests],
    mutations: [...run.mutations],
    sources: { ...run.sources },
    nodes: new Map(run.nodes),
    traceLogs: [...run.traceLogs],
    screencastFrames: [...run.screencastFrames],
    pageResources: [...run.pageResources],
    resourceReReads: [...run.resourceReReads],
    orderEvents: [...run.orderEvents]
  }
}

/**
 * `live` with the page text of its rows, replayed from the start of `whole`, the
 * run it is a part of: a test may continue on a page an earlier one opened.
 * Building a text walks the page, so a whole run asks for those of its failures
 * only, and a large page gives some rows none (`MAX_WALKED_ELEMENTS`).
 */
export async function withPageTexts(
  live: Readonly<ActiveRun>,
  whole: Readonly<Stream>,
  of: 'every row' | 'failures'
): Promise<Readonly<ActiveRun>> {
  if (live.actionSnapshots.length || !whole.mutations.length) {
    return live
  }
  // Copied before the first pause, since a live run goes on during it.
  const run = copyOf(live)
  // The rows the trace will show: a lookup is one when its test failed on it.
  const actionOf = actionResolver(
    inOrder(run.commands),
    testMetadataFromNodes(run.nodes)
  )
  const rows = run.commands.filter(actionOf)
  const wanted = new Set(
    of === 'failures' ? rows.filter((row) => row.error) : rows
  )
  const texts = new Map<CommandLog, string>()
  const streams = [...new Set([...wanted].map(workerOf))].map((worker) => {
    const own = besideWorkersOf(
      [...wanted].filter((row) => workerOf(row) === worker)
    )
    return {
      commands: whole.commands.filter(own),
      mutations: whole.mutations.filter(own)
    }
  })
  for (const stream of streams) {
    try {
      await workerPageTexts(
        stream,
        run.nodes,
        wanted,
        texts,
        MAX_WALKED_ELEMENTS / streams.length
      )
    } catch (err) {
      // A page that cannot be rebuilt costs its rows their text, not the trace.
      log.warn(
        `could not rebuild the page: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }
  return {
    ...run,
    actionSnapshots: rows.map((row) => ({
      timestamp: row.timestamp,
      command: row.command,
      ...(row.screenshot ? { screenshot: row.screenshot } : {}),
      ...(texts.has(row) ? { snapshotText: texts.get(row)! } : {})
    }))
  }
}
