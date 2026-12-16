import {
  networkRequestWindow,
  type CommandLog,
  type NetworkRequest
} from '@wdio/devtools-shared'

import { DUPLICATE_REQUEST_TOLERANCE_MS, ORIGINLESS_BASE } from './constants.js'
import { bodyCarries } from './failure-value.js'
import { answerOrderChanges, answerRanks } from './answer-order.js'
import { hostOf, pageSiteOf, siteOf } from './network-origin.js'
import type {
  CompareRun,
  KeyedRequest,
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

function absoluteHref(url: string): string | undefined {
  try {
    return new URL(url).href
  } catch {
    return undefined
  }
}

// Within one run the full URL must agree; the page collector keeps a relative fetch URL as written.
function sameUrl(pageUrl: string, driverUrl: string): boolean {
  const page = absoluteHref(pageUrl)
  const driver = absoluteHref(driverUrl) ?? driverUrl
  return page ? page === driver : driver.endsWith(pageUrl.replace(/^\.\//, ''))
}

/** Drops the driver twin of a fetch/XHR the page also recorded (service, Nightwatch); the page row has the body. */
export function collapseDuplicateRows(
  rows: readonly NetworkRequest[]
): KeyedRequest[] {
  const entries = rows.map((request) => ({
    request,
    key: requestKey(request),
    host: undefined as string | undefined,
    start: networkRequestWindow(request).start
  }))
  const drivers = entries.filter((entry) => isDriverRow(entry.request))
  const dropped = new Set<NetworkRequest>()
  for (const call of entries.filter((entry) => isPageCall(entry.request))) {
    let match: (typeof entries)[number] | undefined
    let nearest = DUPLICATE_REQUEST_TOLERANCE_MS
    for (const driver of drivers) {
      const delta = Math.abs(driver.start - call.start)
      if (
        delta <= nearest &&
        !dropped.has(driver.request) &&
        driver.request.method === call.request.method &&
        sameUrl(call.request.url, driver.request.url)
      ) {
        match = driver
        nearest = delta
      }
    }
    if (match) {
      dropped.add(match.request)
      call.key = match.key
      // The page lists a fetch as written (`/api/user`); its driver twin knows the host.
      call.host = hostOf(call.request.url) ?? hostOf(match.request.url)
      // Only the driver saw the replay answer the request.
      if (match.request.replayed) {
        call.request = { ...call.request, replayed: true }
      }
    }
  }
  return entries
    .filter((entry) => !dropped.has(entry.request))
    .map(({ request, key, host }) => ({
      request,
      key,
      ...(host ? { host } : {})
    }))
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
    (a, b) => startOf(a.request) - startOf(b.request)
  )
  const out = new Map<string, SideRequest[]>()
  for (const { request, key, host } of rows) {
    const entry = {
      request,
      finishedBefore: finishedBefore(request, run.commands),
      ...(host ? { host } : {})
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

/** Where a request went, and whether the baseline's response holds the value its failed assertion received. */
function origins(
  baseline: SideRequest | undefined,
  latest: SideRequest | undefined,
  pageSite: string | undefined,
  failureValue: string | undefined
): Pick<NetworkComparison, 'host' | 'thirdParty' | 'carriesFailureValue'> {
  const side = baseline ?? latest
  const host = side?.host ?? (side ? hostOf(side.request.url) : undefined)
  return {
    host,
    thirdParty: Boolean(pageSite && host && siteOf(host) !== pageSite),
    carriesFailureValue: Boolean(
      failureValue && bodyCarries(baseline?.request.responseBody, failureValue)
    )
  }
}

/** Matches requests across the runs and flags a changed finishing position (the race signal), status, body or presence. A response holding `failureValue`, what the baseline's failed assertion received, sorts first. */
export function compareNetwork(
  baseline: CompareRun,
  latest: CompareRun,
  failureValue?: string,
  /** The latest run replayed recorded responses without their order: they were answered as soon as asked. */
  dataReplay = false
): NetworkComparison[] {
  const a = byOccurrence(baseline)
  const b = byOccurrence(latest)
  const pageSite = pageSiteOf(baseline) ?? pageSiteOf(latest)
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
        differences: differencesOf(listA[i], listB[i]),
        ...origins(listA[i], listB[i], pageSite, failureValue)
      })
    }
  }
  // A data-only replay answers a recorded request at once, so its timing and rank say nothing: only live rows rank.
  const answeredLive = dataReplay
    ? out.filter((comparison) => !comparison.latest?.request.replayed)
    : out
  if (dataReplay) {
    for (const comparison of out) {
      if (comparison.latest?.request.replayed) {
        comparison.differences = comparison.differences.filter(
          (difference) => difference !== 'order'
        )
      }
    }
  }
  // Every rank is shown, so a replay that kept the failed run's order still says what that order was.
  for (const [comparison, rank] of answerRanks(answeredLive)) {
    comparison.answerRank = rank
  }
  for (const [comparison, changes] of answerOrderChanges(answeredLive)) {
    comparison.differences.push('answerOrder')
    comparison.answerOrder = changes
  }
  return out.sort(
    (x, y) =>
      Number(y.carriesFailureValue) - Number(x.carriesFailureValue) ||
      sortPosition(x) - sortPosition(y)
  )
}
