import {
  ACTION_SNAPSHOT_PAGE_SOURCE_KEY,
  type BaselinePreserveRequest,
  isNativePlatform,
  orderEventTime,
  type ActionSnapshot,
  type OrderEvent,
  type TestStatus
} from '@wdio/devtools-shared'

import type { ActiveRun, SessionStreams, TimeWindowNode } from './types.js'

export function freshRun(): ActiveRun {
  return { ...freshStreams(), nodes: new Map(), startedAt: Date.now() }
}

export function freshStreams(): SessionStreams {
  return {
    commands: [],
    consoleLogs: [],
    networkRequests: [],
    mutations: [],
    sources: {},
    traceLogs: [],
    screencastFrames: [],
    actionSnapshots: [],
    pageResources: [],
    resourceReReads: [],
    orderEvents: []
  }
}

/** A session id from untrusted wire or request data: anything but a non-empty string names none. */
export function sessionIdOf(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

/** The preserve request in an untrusted body, or undefined when it is malformed. */
export function preserveRequestOf(
  body: Partial<BaselinePreserveRequest> | undefined
): BaselinePreserveRequest | undefined {
  const { testUid, scope } = body || {}
  const sessionId = sessionIdOf(body?.sessionId)
  if (!testUid || (scope !== 'test' && scope !== 'suite')) {
    return undefined
  }
  if (sessionId !== body?.sessionId) {
    return undefined
  }
  return { testUid, scope, ...(sessionId ? { sessionId } : {}) }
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
  return {
    ...rest,
    ...(typeof pageSource === 'string' && pageSource.trim()
      ? { pageSource }
      : {}),
    ...(isNativePlatform(platform) ? { platform } : {})
  }
}

/** The browser a session's metadata names, if any. */
export function browserNameOf(
  metadata: ActiveRun['metadata']
): string | undefined {
  const name = (metadata?.capabilities as { browserName?: unknown } | undefined)
    ?.browserName
  return typeof name === 'string' ? name : undefined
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
