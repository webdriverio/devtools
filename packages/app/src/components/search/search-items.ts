// What the search finds in the run on screen, and how well each entry answers what was typed.

import {
  failedCommands,
  isFailedRequest,
  parseSnapshotLine,
  TEST_STATE,
  TRACE_OUTCOME,
  type CommandLog,
  type ConsoleLog,
  type NetworkRequest,
  type TraceActionChild
} from '@wdio/devtools-shared'

import { traceName } from '../../utils/trace-summary.js'
import type { TraceRunEntry } from '../../controller/trace-run.js'
import type {
  SuiteStatsFragment,
  TestStatsFragment
} from '../../controller/types.js'
import { actionText } from '../workbench/actionItems/target.js'
import { formatConsoleArgs } from '../workbench/console-filter.js'

export const SEARCH_KIND = {
  FAILURE: 'Failures',
  VIEW: 'Go to',
  TEST: 'Tests and steps',
  TRACE: 'Traces',
  ACTION: 'Actions',
  PAGE: 'On the page',
  REQUEST: 'Requests',
  LOG: 'Console'
} as const

export type SearchKind = (typeof SEARCH_KIND)[keyof typeof SEARCH_KIND]

/** What picking a result shows. */
export type SearchTarget =
  | { type: 'command'; command: CommandLog }
  | { type: 'test'; uid: string }
  | { type: 'request'; id: string }
  | { type: 'log'; at: number }
  | { type: 'trace'; id: number }
  | { type: 'tab'; label: string }
  | { type: 'event'; name: string }

export interface SearchItem {
  kind: SearchKind
  label: string
  detail?: string
  failed?: boolean
  target: SearchTarget
}

export interface SearchGroup {
  kind: SearchKind
  items: SearchItem[]
  /** Matches past the ones listed. */
  more: number
}

/** The run as the panels hold it. */
export interface SearchSource {
  commands: readonly CommandLog[]
  requests: readonly NetworkRequest[]
  logs: readonly ConsoleLog[]
  suites: readonly Record<string, SuiteStatsFragment>[]
  groups?: readonly TraceActionChild[]
  traces?: readonly TraceRunEntry[]
  views: readonly SearchItem[]
}

const PER_GROUP = 8
/** Added to a group each time more of it is asked for. */
const MORE_STEP = 50
const MAX_LABEL_CHARS = 300
/** Page text is searched from here on; one or two letters match every page. */
const MIN_PAGE_CHARS = 3

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

const titleOf = (command: CommandLog) => oneLine(actionText(command))

function actionItems(commands: readonly CommandLog[]): SearchItem[] {
  const failures = new Set(failedCommands(commands))
  const polled = new Set<string>()
  // A wait repeats its reads until one answers; each is found once.
  const isRepeat = (command: CommandLog) => {
    if (command.parentId === undefined || failures.has(command)) {
      return false
    }
    const read = `${command.parentId} ${titleOf(command)}`
    return polled.has(read) || !polled.add(read)
  }
  return commands
    .filter((command) => !isRepeat(command))
    .map((command) => {
      const failed = failures.has(command)
      const where = command.callSource?.split(/[\\/]/).slice(-1)[0]
      return {
        kind: failed ? SEARCH_KIND.FAILURE : SEARCH_KIND.ACTION,
        label: titleOf(command),
        detail: failed
          ? [where, oneLine(command.error?.message ?? '')]
              .filter(Boolean)
              .join(' · ')
          : where,
        failed,
        target: { type: 'command', command }
      }
    })
}

function requestItems(requests: readonly NetworkRequest[]): SearchItem[] {
  return requests.map((request) => ({
    kind: SEARCH_KIND.REQUEST,
    label: oneLine(`${request.method} ${request.url}`),
    detail: request.status ? String(request.status) : request.error,
    failed: isFailedRequest(request),
    target: { type: 'request', id: request.id }
  }))
}

function logItems(logs: readonly ConsoleLog[]): SearchItem[] {
  return logs.map((log) => ({
    kind: SEARCH_KIND.LOG,
    label: oneLine(formatConsoleArgs(log.args)),
    detail: log.type,
    failed: log.type === 'error',
    target: { type: 'log', at: log.timestamp }
  }))
}

function suiteItems(source: SearchSource): SearchItem[] {
  const items = new Map<string, SearchItem>()
  const addTest = (test: TestStatsFragment, path: string[]) =>
    items.set(test.uid, {
      kind: SEARCH_KIND.TEST,
      label: oneLine(test.title ?? test.uid),
      detail: path.join(' › '),
      failed: test.state === TEST_STATE.FAILED,
      target: { type: 'test', uid: test.uid }
    })
  const walk = (suite: SuiteStatsFragment, path: string[]) => {
    const inside = [...path, suite.title ?? '']
    suite.tests?.forEach((test) => addTest(test, inside))
    suite.suites?.forEach((child) => walk(child, inside))
  }
  source.suites
    .flatMap((chunk) => Object.values(chunk))
    .filter((suite) => !suite.parent)
    .forEach((suite) => walk(suite, []))
  return [...items.values()]
}

/** A trace's named groups, each opening on its first action. */
function groupItems(
  children: readonly TraceActionChild[],
  commands: readonly CommandLog[],
  path: string[] = []
): SearchItem[] {
  return children.flatMap((child) => {
    if (!('group' in child)) {
      return []
    }
    const { title, children: inside } = child.group
    const first = firstCommand(inside, commands)
    const below = groupItems(inside, commands, [...path, title])
    return first
      ? [
          {
            kind: SEARCH_KIND.TEST,
            label: oneLine(title),
            detail: path.join(' › '),
            target: { type: 'command' as const, command: first }
          },
          ...below
        ]
      : below
  })
}

function firstCommand(
  children: readonly TraceActionChild[],
  commands: readonly CommandLog[]
): CommandLog | undefined {
  for (const child of children) {
    const found =
      'group' in child
        ? firstCommand(child.group.children, commands)
        : commands[child.commandIndex]
    if (found) {
      return found
    }
  }
  return undefined
}

function traceItems(traces: readonly TraceRunEntry[]): SearchItem[] {
  return traces.flatMap((entry) =>
    entry.status === 'ready'
      ? [
          {
            kind: SEARCH_KIND.TRACE,
            label: oneLine(traceName(entry.label, entry.summary)),
            detail: entry.path,
            failed: entry.summary.outcome === TRACE_OUTCOME.FAILED,
            target: { type: 'trace' as const, id: entry.id }
          }
        ]
      : []
  )
}

/** Everything the page showed, each text once with the first action that saw it. */
function pageItems(commands: readonly CommandLog[]): SearchItem[] {
  const seen = new Map<string, SearchItem>()
  let previous: string | undefined
  for (const command of commands) {
    const { snapshotText } = command
    if (!snapshotText || snapshotText === previous) {
      continue
    }
    previous = snapshotText
    for (const line of snapshotText.split('\n')) {
      const name = parseSnapshotLine(line)?.name
      if (name && !seen.has(name)) {
        seen.set(name, {
          kind: SEARCH_KIND.PAGE,
          label: oneLine(name),
          detail: `first seen at ${titleOf(command)}`,
          target: { type: 'command', command }
        })
      }
    }
  }
  return [...seen.values()]
}

/** How well `item` answers the words typed: 0 for not at all, more the earlier and the more whole the match. */
export function matchScore(item: SearchItem, words: readonly string[]): number {
  const label = item.label.toLowerCase()
  // Page text answers for itself; its detail only says where it was seen.
  const detail =
    item.kind === SEARCH_KIND.PAGE ? '' : (item.detail?.toLowerCase() ?? '')
  let score = 0
  for (const word of words) {
    const at = label.indexOf(word)
    if (at === 0) {
      score += 4
    } else if (at > 0) {
      score += /[a-z0-9]/.test(label[at - 1]) ? 2 : 3
    } else if (detail.includes(word)) {
      score += 1
    } else {
      return 0
    }
  }
  return score + (item.failed ? 0.5 : 0)
}

function grouped(
  items: readonly SearchItem[],
  opened: ReadonlyMap<SearchKind, number>
): SearchGroup[] {
  const groups = new Map<SearchKind, SearchItem[]>()
  for (const item of items) {
    const group = groups.get(item.kind)
    if (group) {
      group.push(item)
    } else {
      groups.set(item.kind, [item])
    }
  }
  return [...groups].map(([kind, all]) => {
    const shown = PER_GROUP + (opened.get(kind) ?? 0) * MORE_STEP
    return {
      kind,
      // Matched whole, and cut only to be shown.
      items: all.slice(0, shown).map((item) => ({
        ...item,
        label: item.label.slice(0, MAX_LABEL_CHARS),
        detail: item.detail?.slice(0, MAX_LABEL_CHARS)
      })),
      more: Math.max(0, all.length - shown)
    }
  })
}

/** One run's searchable entries, built when the search opens; its page text only once a query needs it. */
export class SearchIndex {
  readonly #source: SearchSource
  readonly #items: SearchItem[]
  #pages?: SearchItem[]

  constructor(source: SearchSource) {
    this.#source = source
    const { commands, groups } = source
    this.#items = [
      ...actionItems(commands),
      ...traceItems(source.traces ?? []),
      ...(groups ? groupItems(groups, commands) : suiteItems(source)),
      ...source.views,
      ...requestItems(source.requests),
      ...logItems(source.logs)
    ]
  }

  /** Before anything is typed: what failed, then where to go. */
  get #suggested(): SearchItem[] {
    return [SEARCH_KIND.FAILURE, SEARCH_KIND.VIEW].flatMap((kind) =>
      this.#items.filter((item) => item.kind === kind)
    )
  }

  /** The groups that answer `query`, the best answer's group first; `opened` says how often more of a group was asked for. */
  find(
    query: string,
    opened: ReadonlyMap<SearchKind, number> = new Map()
  ): SearchGroup[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) {
      return grouped(this.#suggested, opened)
    }
    const searched =
      query.trim().length >= MIN_PAGE_CHARS
        ? [
            ...this.#items,
            ...(this.#pages ??= pageItems(this.#source.commands))
          ]
        : this.#items
    return grouped(
      searched
        .map((item) => ({ item, score: matchScore(item, words) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .map(({ item }) => item),
      opened
    )
  }
}
