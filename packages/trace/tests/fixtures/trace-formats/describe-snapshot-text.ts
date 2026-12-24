// How many rows a reader should show page text for, counted from a fixture's raw entries.

import { strFromU8 } from 'fflate'

import { SCREENSHOT_URL_ORIGIN } from '../../../src/trace-reader-constants.js'

type Entries = Record<string, Uint8Array>
type TraceEvent = Record<string, unknown> & { type?: string }

interface Capture {
  callId: string
  pageId: string
  wallTime: number
  snapshotName?: string
  phase?: string
  isMainFrame?: boolean
  resourceOverrides?: { url?: string }[]
}

function streams(entries: Entries): TraceEvent[][] {
  return Object.entries(entries)
    .filter(([name]) => name.endsWith('.trace'))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, bytes]) =>
      strFromU8(bytes)
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as TraceEvent)
    )
}

/** Each callId's end on the wall clock: its `after` (a later stream's winning), else its `before`, offset by its stream's clock anchor. */
function rowEnds(entries: Entries): Map<string, number> {
  const ends = new Map<string, number>()
  const afters = new Set<string>()
  for (const events of streams(entries)) {
    const context = events.find((event) => event.type === 'context-options')
    const anchor = context
      ? Number(context.wallTime) - Number(context.monotonicTime ?? 0)
      : 0
    for (const event of events) {
      const callId = String(event.callId)
      if (event.type === 'after') {
        ends.set(callId, Number(event.endTime) + anchor)
        afters.add(callId)
      } else if (event.type === 'before' && !afters.has(callId)) {
        ends.set(callId, Number(event.startTime) + anchor)
      }
    }
  }
  return ends
}

/** Another tool's captures of the page after an action, in a main frame. */
function pageCaptures(events: TraceEvent[]): Capture[] {
  return events
    .filter((event) => event.type === 'frame-snapshot')
    .map((event) => event.snapshot as Capture)
    .filter(
      (capture) =>
        capture.isMainFrame !== false &&
        (capture.snapshotName?.startsWith('after@') ||
          capture.phase === 'after') &&
        !(capture.resourceOverrides ?? []).some((override) =>
          override.url?.startsWith(`${SCREENSHOT_URL_ORIGIN}/`)
        )
    )
}

/** Rows with this writer's `-snapshot.txt`; in a zip with none, the rows another tool captured after, and each row ending at or after its first such capture, which shows the latest earlier one. */
export function rowsWithSnapshotText(
  events: TraceEvent[],
  entries: Entries,
  actionIds: ReadonlySet<string>
): number {
  const snapshots = events
    .filter((event) => event.type === 'frame-snapshot')
    .map((event) => event.snapshot as Capture)
  const own = snapshots.filter(
    (snap) =>
      `resources/${snap.pageId}-${snap.wallTime}-snapshot.txt` in entries
  )
  if (own.length) {
    return new Set(
      own.map((snap) => snap.callId).filter((id) => actionIds.has(id))
    ).size
  }
  const captures = pageCaptures(events)
  const captured = new Set(captures.map((capture) => capture.callId))
  const first = Math.min(...captures.map((capture) => capture.wallTime))
  const ends = rowEnds(entries)
  return [...actionIds].filter(
    (id) => captured.has(id) || (ends.get(id) ?? -Infinity) >= first
  ).length
}
