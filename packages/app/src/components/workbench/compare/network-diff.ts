import {
  networkRequestWindow,
  type CommandLog,
  type NetworkRequest
} from '@wdio/devtools-shared'

import { DUPLICATE_REQUEST_TOLERANCE_MS, ORIGINLESS_BASE } from './constants.js'
import type {
  CompareRun,
  NetworkComparison,
  NetworkDifference,
  SideRequest
} from './types.js'

function requestPath(url: string): string {
  try {
    return new URL(url, ORIGINLESS_BASE).pathname
  } catch {
    return url
  }
}

/** Method and path; host, port and query (cache busters) differ per run. An unknown method keys by path alone. */
export function requestKey(request: NetworkRequest): string {
  const path = requestPath(request.url)
  return request.method ? `${request.method} ${path}` : path
}

const isDriverRow = (row: NetworkRequest) => row.wallTime !== undefined
const isPageCall = (row: NetworkRequest) =>
  row.wallTime === undefined &&
  row.source === undefined &&
  (row.type === 'fetch' || row.type === 'xhr')

/** Drops the driver twin of a fetch/XHR the page also recorded (service, Nightwatch); the page row has the body. */
export function collapseDuplicateRows(
  rows: readonly NetworkRequest[]
): NetworkRequest[] {
  const keyed = rows.map((row) => ({
    row,
    key: requestKey(row),
    start: networkRequestWindow(row).start
  }))
  const drivers = keyed.filter((entry) => isDriverRow(entry.row))
  const dropped = new Set<NetworkRequest>()
  for (const call of keyed.filter((entry) => isPageCall(entry.row))) {
    let match: NetworkRequest | undefined
    let nearest = DUPLICATE_REQUEST_TOLERANCE_MS
    for (const { row, key, start } of drivers) {
      const delta = Math.abs(start - call.start)
      if (key === call.key && !dropped.has(row) && delta <= nearest) {
        match = row
        nearest = delta
      }
    }
    if (match) {
      dropped.add(match)
    }
  }
  return rows.filter((row) => !dropped.has(row))
}

export function finishedBefore(
  request: NetworkRequest,
  commands: readonly CommandLog[]
): number | null {
  if (request.endTime === undefined) {
    return null
  }
  const end = networkRequestWindow(request).end
  // By time, not array position: Nightwatch flushes native asserts at test end.
  let next = commands.length
  let nextStart = Number.POSITIVE_INFINITY
  for (const [index, command] of commands.entries()) {
    const start = command.startTime ?? command.timestamp
    if (typeof start === 'number' && start > end && start < nextStart) {
      next = index
      nextStart = start
    }
  }
  return next
}

function byOccurrence(run: CompareRun): Map<string, SideRequest[]> {
  const startOf = (row: NetworkRequest) => networkRequestWindow(row).start
  const rows = collapseDuplicateRows(run.requests).sort(
    (a, b) => startOf(a) - startOf(b)
  )
  const out = new Map<string, SideRequest[]>()
  for (const request of rows) {
    const key = requestKey(request)
    const entry = {
      request,
      finishedBefore: finishedBefore(request, run.commands)
    }
    out.set(key, [...(out.get(key) ?? []), entry])
  }
  return out
}

function differencesOf(
  baseline: SideRequest | undefined,
  latest: SideRequest | undefined
): NetworkDifference[] {
  if (!baseline || !latest) {
    return ['missing']
  }
  const out: NetworkDifference[] = []
  if (baseline.finishedBefore !== latest.finishedBefore) {
    out.push('order')
  }
  if (baseline.request.status !== latest.request.status) {
    out.push('status')
  }
  const a = baseline.request.responseBody
  const b = latest.request.responseBody
  if (a !== undefined && b !== undefined && a !== b) {
    out.push('body')
  }
  return out
}

// A request that never finished sorts last.
function sortPosition(comparison: NetworkComparison): number {
  const positions = [comparison.baseline, comparison.latest].map(
    (side) => side?.finishedBefore ?? Number.MAX_SAFE_INTEGER
  )
  return Math.min(...positions)
}

/** Matches requests across the runs and flags a changed finishing position (the race signal), status, body or presence. */
export function compareNetwork(
  baseline: CompareRun,
  latest: CompareRun
): NetworkComparison[] {
  const a = byOccurrence(baseline)
  const b = byOccurrence(latest)
  const out: NetworkComparison[] = []
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const listA = a.get(key) ?? []
    const listB = b.get(key) ?? []
    for (let i = 0; i < Math.max(listA.length, listB.length); i++) {
      out.push({
        key,
        occurrence: i,
        baseline: listA[i],
        latest: listB[i],
        differences: differencesOf(listA[i], listB[i])
      })
    }
  }
  return out.sort((x, y) => sortPosition(x) - sortPosition(y))
}
