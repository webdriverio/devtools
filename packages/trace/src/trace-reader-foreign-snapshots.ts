// The page text of a zip another tool wrote, which stores each capture as a DOM snapshot where our writer stores
// `-snapshot.txt`: each action shows the page after it, and one with no capture of its own the latest earlier one.

import type { CommandLog, TraceSnapshotSource } from '@wdio/devtools-shared'

import { cutSnapshotText, domSnapshotText } from './dom-snapshot-text.js'
import { frameDocuments, type FrameDocument } from './foreign-dom.js'
import {
  buildSnapshotSources,
  isAfterCapture,
  isOwnCapture
} from './trace-reader-snapshots.js'
import type { FrameSnapshotEvent, MergedEvents } from './trace-reader-types.js'

type FrameSnapshot = FrameSnapshotEvent['snapshot']

interface PageCapture {
  snapshot: FrameSnapshot
  text: string
}

/** Each frame's snapshots in the order taken, the order a reference's offset counts in. */
function snapshotsByFrame(
  frameSnapshots: readonly FrameSnapshotEvent[]
): FrameSnapshot[][] {
  const frames = new Map<unknown, FrameSnapshot[]>()
  for (const { snapshot } of frameSnapshots) {
    const key = snapshot.frameId ?? snapshot.pageId
    const frame = frames.get(key)
    if (frame) {
      frame.push(snapshot)
    } else {
      frames.set(key, [snapshot])
    }
  }
  return [...frames.values()]
}

/** Bounds what building every capture's page text may cost a trace, in resolved nodes; captures past it show as cut. */
const MAX_TRACE_NODES = 1_000_000

/** The page text of one frame's after captures of a main frame, each unchanged page built once while the trace's node budget lasts. */
function framePageCaptures(
  snapshots: readonly FrameSnapshot[],
  budget: { nodes: number }
): PageCapture[] {
  const { documentAt, rootOf } = frameDocuments(
    snapshots.map(({ html }) => html)
  )
  // Keyed by the element a capture's root resolves to, then by its address, which heads the text.
  const built = new Map<unknown, Map<string | undefined, string>>()
  const captures: PageCapture[] = []
  snapshots.forEach((snapshot, at) => {
    const root = rootOf(at)
    if (snapshot.isMainFrame === false || !isAfterCapture(snapshot) || !root) {
      return
    }
    const url =
      typeof snapshot.frameUrl === 'string' ? snapshot.frameUrl : undefined
    const texts = built.get(root) ?? new Map<string | undefined, string>()
    built.set(root, texts)
    let text = texts.get(url)
    if (text === undefined) {
      text = pageText(() => documentAt(at), url, budget, snapshot.callId)
      texts.set(url, text)
    }
    if (text) {
      captures.push({ snapshot, text })
    }
  })
  return captures
}

/** One capture's page text, the cut note alone once the trace's budget is spent or when building it fails; empty when the capture holds no document. */
function pageText(
  resolve: () => FrameDocument | undefined,
  url: string | undefined,
  budget: { nodes: number },
  callId: string
): string {
  if (budget.nodes <= 0) {
    return cutSnapshotText(url)
  }
  try {
    const resolved = resolve()
    if (!resolved) {
      return ''
    }
    budget.nodes -= resolved.visited
    return domSnapshotText(resolved.root, url, resolved.truncated)
  } catch (error) {
    console.warn(
      `trace: the page text of the capture after ${callId} could not be built, so it shows as cut (${error instanceof Error ? error.message : String(error)})`
    )
    return cutSnapshotText(url)
  }
}

/** The page text of every after capture of a main frame, by time. */
function pageCaptures(
  frameSnapshots: readonly FrameSnapshotEvent[]
): PageCapture[] {
  const budget = { nodes: MAX_TRACE_NODES }
  return snapshotsByFrame(frameSnapshots)
    .flatMap((snapshots) => framePageCaptures(snapshots, budget))
    .sort((a, b) => a.snapshot.wallTime - b.snapshot.wallTime)
}

/** The capture each action shows: its own, else the latest earlier one of the page it ran on, or of any page for an action that names none. */
function shownCaptures(
  commands: readonly CommandLog[],
  captures: readonly PageCapture[],
  pageOf: (callId: string) => string | undefined
): Map<string, PageCapture> {
  const own = new Map(
    captures.map((capture) => [capture.snapshot.callId, capture])
  )
  const latestOfPage = new Map<string, PageCapture>()
  let latest: PageCapture | undefined
  let next = 0
  const shown = new Map<string, PageCapture>()
  // The commands are in time order, so the captures at or before each one only grow.
  for (const { callId, timestamp } of commands) {
    while (
      next < captures.length &&
      captures[next]!.snapshot.wallTime <= timestamp
    ) {
      latest = captures[next++]
      latestOfPage.set(latest!.snapshot.pageId, latest!)
    }
    const page = callId === undefined ? undefined : pageOf(callId)
    const capture =
      (callId && own.get(callId)) ||
      (page === undefined ? latest : latestOfPage.get(page))
    if (callId && capture) {
      shown.set(callId, capture)
    }
  }
  return shown
}

/** The capture each action shows, as the writer claimed it; in a zip another tool wrote, also each action's page text, from the capture after it or the latest earlier one of its page. */
export function claimPageText(
  commands: readonly CommandLog[],
  events: Pick<MergedEvents, 'frameSnapshots' | 'befores'>,
  names: ReadonlySet<string>
): Record<string, TraceSnapshotSource> | undefined {
  const { frameSnapshots, befores } = events
  const sources = buildSnapshotSources(frameSnapshots, names)
  const foreign = frameSnapshots.filter(
    ({ snapshot }) => !isOwnCapture(snapshot)
  )
  if (!foreign.length || commands.some((command) => command.snapshotText)) {
    return sources
  }
  const captures = pageCaptures(foreign)
  // A Map, so a hostile callId such as `__proto__` stays a plain key.
  const claimed = new Map(Object.entries(sources ?? {}))
  const pageOf = (callId: string) => befores.get(callId)?.pageId
  const shown = shownCaptures(commands, captures, pageOf)
  for (const command of commands) {
    const capture = command.callId && shown.get(command.callId)
    if (!capture) {
      continue
    }
    command.snapshotText = capture.text
    // A capture of the action's own that shows no page text, such as a subframe's, does not name the one shown.
    if (
      capture.snapshot.callId !== command.callId ||
      !claimed.has(command.callId!)
    ) {
      claimed.set(command.callId!, {
        timestamp: capture.snapshot.wallTime,
        ownerCallId: capture.snapshot.callId
      })
    }
  }
  return claimed.size ? Object.fromEntries(claimed) : undefined
}
