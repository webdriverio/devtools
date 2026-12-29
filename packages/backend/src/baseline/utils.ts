import {
  ACTION_SNAPSHOT_PAGE_SOURCE_KEY,
  failedCommands,
  isNativePlatform,
  noteWorker,
  orderEventTime,
  workerOf,
  type ActionSnapshot,
  type CommandLog,
  type OrderEvent,
  type TestError,
  type TestStatus
} from '@wdio/devtools-shared'

import type { ActiveRun, TimeWindowNode } from './types.js'

/** The error of a test's last failed row, for an adapter that reports the outcome alone. */
export function lastRowError(
  commands: readonly CommandLog[]
): TestError | undefined {
  return failedCommands(commands)
    .filter((row) => row.error?.message)
    .pop()?.error
}

export function freshRun(): ActiveRun {
  return {
    commands: [],
    consoleLogs: [],
    networkRequests: [],
    mutations: [],
    sources: {},
    nodes: new Map(),
    startedAt: Date.now(),
    traceLogs: [],
    screencastFrames: [],
    actionSnapshots: [],
    pageResources: [],
    resourceReReads: [],
    orderEvents: []
  }
}

/** Coerce a Date | ISO string | number from the WS payload into ms-since-epoch. */
export function toMs(value: unknown): number | undefined {
  if (value === null || value === undefined) {
    return undefined
  }
  if (typeof value === 'number') {
    return value
  }
  if (typeof value === 'string') {
    const t = Date.parse(value)
    return Number.isFinite(t) ? t : undefined
  }
  if (value instanceof Date) {
    return value.getTime()
  }
  return undefined
}

/** A test the run only announced, at one moment. It has no earlier attempt: commands already here are its own, sent by a parallel worker before the process that owns the tree said it began. */
export function waitsToRun({ state, start, end }: TimeWindowNode): boolean {
  return state === 'pending' && start === end
}

export function pickMin(
  a: number | undefined,
  b: number | undefined
): number | undefined {
  if (a === undefined) {
    return b
  }
  if (b === undefined) {
    return a
  }
  return Math.min(a, b)
}

export function pickMax(
  a: number | undefined,
  b: number | undefined
): number | undefined {
  if (a === undefined) {
    return b
  }
  if (b === undefined) {
    return a
  }
  return Math.max(a, b)
}

/** Untrusted wire data: an empty or non-string page source, or a platform the parser does not know, is dropped rather than parsed at export. */
export function withValidNativeSource(snap: ActionSnapshot): ActionSnapshot {
  const {
    [ACTION_SNAPSHOT_PAGE_SOURCE_KEY]: pageSource,
    platform,
    ...rest
  } = snap
  if (pageSource === undefined && platform === undefined) {
    return snap
  }
  const valid = {
    ...rest,
    ...(typeof pageSource === 'string' && pageSource.trim()
      ? { pageSource }
      : {}),
    ...(isNativePlatform(platform) ? { platform } : {})
  }
  // Known by the object, which this one replaces.
  noteWorker([valid], workerOf(snap))
  return valid
}

/** The browser a session's metadata names, if any. */
export function browserNameOf(
  metadata: ActiveRun['metadata']
): string | undefined {
  const name = (metadata?.capabilities as { browserName?: unknown } | undefined)
    ?.browserName
  return typeof name === 'string' ? name : undefined
}

/** A node with every suite, test and step below it. */
export function subtreeOf(
  node: TimeWindowNode,
  nodes: ReadonlyMap<string, TimeWindowNode>
): TimeWindowNode[] {
  return [
    node,
    ...node.childUids.flatMap((uid) => {
      const child = nodes.get(uid)
      return child ? subtreeOf(child, nodes) : []
    })
  ]
}

/** Worst-case rollup so a suite snapshot doesn't show "unknown". */
export function deriveState(
  node: TimeWindowNode,
  nodes: ReadonlyMap<string, TimeWindowNode>
): TestStatus | undefined {
  if (node.state) {
    return node.state
  }
  let hasFailed = false
  let hasRunning = false
  let hasPassed = false
  const visit = (n: TimeWindowNode) => {
    if (n.state === 'failed') {
      hasFailed = true
    } else if (n.state === 'running' || n.state === 'pending') {
      hasRunning = true
    } else if (n.state === 'passed') {
      hasPassed = true
    }
    for (const childUid of n.childUids) {
      const child = nodes.get(childUid)
      if (child) {
        visit(child)
      }
    }
  }
  visit(node)
  if (hasFailed) {
    return 'failed'
  }
  if (hasRunning) {
    return 'running'
  }
  if (hasPassed) {
    return 'passed'
  }
  return undefined
}

/** A run's order events in a preserved window, or nothing when the run recorded no order. */
export function orderEventsWithin(
  events: readonly OrderEvent[],
  inWindow: (t: number) => boolean
): { orderEvents?: OrderEvent[] } {
  return events.length === 0
    ? {}
    : { orderEvents: events.filter((event) => inWindow(orderEventTime(event))) }
}

export type NodeLabels = Pick<
  TimeWindowNode,
  'title' | 'fullTitle' | 'file' | 'callSource' | 'featureFile' | 'featureLine'
>

function textOr(value: unknown, kept: string | undefined): string | undefined {
  return typeof value === 'string' ? value : kept
}

// A later frame that omits a label keeps the one an earlier frame sent.
export function nodeLabels(
  n: Record<string, unknown>,
  existing: TimeWindowNode | undefined
): NodeLabels {
  return {
    title: textOr(n.title, existing?.title),
    fullTitle: textOr(n.fullTitle, existing?.fullTitle),
    file: textOr(n.file, existing?.file),
    callSource: textOr(n.callSource, existing?.callSource),
    featureFile: textOr(n.featureFile, existing?.featureFile),
    featureLine:
      typeof n.featureLine === 'number' ? n.featureLine : existing?.featureLine
  }
}
