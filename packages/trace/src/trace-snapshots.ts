// Per-action snapshot resources and the screencast-frame filmstrip derived
// from them. Split from trace-exporter.ts; the exporter composes these into
// the trace event stream.

import {
  hasScreenshot,
  imageExtension,
  type ActionSnapshot
} from '@wdio/devtools-shared'
import type { TraceZipResource } from './trace-zip-writer.js'

export interface ScreencastFrameEvent {
  type: 'screencast-frame'
  pageId: string
  sha1: string
  elements?: string
  snapshot?: string
  width: number
  height: number
  timestamp: number
}

// The one merge rule for same-timestamp snapshots: richest wins per field,
// first-seen wins for identity (command/url/title, which no export path reads).
// Merging per field matters because the real screenshot and the real elements
// can land on different captures of the same action.
function mergeSnapshotInto(
  existing: ActionSnapshot,
  snap: ActionSnapshot
): void {
  const snapLen = hasScreenshot(snap.screenshot) ? snap.screenshot.length : 0
  const existingLen = hasScreenshot(existing.screenshot)
    ? existing.screenshot.length
    : 0
  if (snapLen > existingLen) {
    existing.screenshot = snap.screenshot
  } else if (!hasScreenshot(existing.screenshot)) {
    existing.screenshot = undefined
  }
  if (!existing.elements?.length && snap.elements?.length) {
    existing.elements = snap.elements
  }
  if (!existing.snapshotText && snap.snapshotText) {
    existing.snapshotText = snap.snapshotText
  }
}

// Two snapshots at the same timestamp (a real post-action capture and a blank
// end-of-scenario one) map to the same `${pageId}-${ts}` resource name, so a
// last-wins write lets a blank frame clobber the real one. Collapse to one per
// timestamp so the resource writer never sees a collision.
function collapseByTimestamp(snapshots: ActionSnapshot[]): ActionSnapshot[] {
  const byTs = new Map<number, ActionSnapshot>()
  const order: number[] = []
  for (const snap of snapshots) {
    const existing = byTs.get(snap.timestamp)
    if (!existing) {
      byTs.set(snap.timestamp, {
        ...snap,
        screenshot: hasScreenshot(snap.screenshot) ? snap.screenshot : undefined
      })
      order.push(snap.timestamp)
      continue
    }
    mergeSnapshotInto(existing, snap)
  }
  return order.map((ts) => byTs.get(ts)!)
}

/** Insert a snapshot, or merge it into the one already holding its timestamp.
 *  Applies the collapse rule at capture time so the accumulator holds one record
 *  per timestamp: a mid-run slice flush reads this array live, before export
 *  would have collapsed it, and would otherwise emit a blank duplicate. */
export function upsertRichestSnapshot(
  snapshots: ActionSnapshot[],
  snap: ActionSnapshot
): void {
  const normalized: ActionSnapshot = {
    ...snap,
    screenshot: hasScreenshot(snap.screenshot) ? snap.screenshot : undefined
  }
  const idx = snapshots.findIndex((s) => s.timestamp === normalized.timestamp)
  if (idx === -1) {
    snapshots.push(normalized)
    return
  }
  mergeSnapshotInto(snapshots[idx]!, normalized)
}

function definedFields(snap: ActionSnapshot): Partial<ActionSnapshot> {
  return Object.fromEntries(
    Object.entries(snap).filter(([, value]) => value !== undefined)
  )
}

/** Supersede the record holding the snapshot's timestamp field by field: a later capture's defined fields win, and one it lacks (a screenshot that timed out) keeps the earlier value. */
export function supersedeSnapshotAt(
  snapshots: ActionSnapshot[],
  snap: ActionSnapshot
): void {
  let merged: ActionSnapshot = {
    ...snap,
    screenshot: hasScreenshot(snap.screenshot) ? snap.screenshot : undefined
  }
  for (let i = snapshots.length - 1; i >= 0; i--) {
    if (snapshots[i]!.timestamp === snap.timestamp) {
      merged = { ...snapshots[i]!, ...definedFields(merged) }
      snapshots.splice(i, 1)
    }
  }
  snapshots.push(merged)
}

/** Name under `resources/` of a snapshot's screenshot, extension sniffed from its bytes. */
export function screenshotResourceName(
  pageId: string,
  timestamp: number,
  screenshot: string
): string {
  return `${pageId}-${timestamp}.${imageExtension(screenshot)}`
}

export function buildSnapshotResources(
  rawSnapshots: ActionSnapshot[],
  pageId: string
): TraceZipResource[] {
  const snapshots = collapseByTimestamp(rawSnapshots)
  const out: TraceZipResource[] = []
  for (const snap of snapshots) {
    const base = `${pageId}-${snap.timestamp}`
    const { screenshot, elements, snapshotText } = snap
    if (hasScreenshot(screenshot)) {
      out.push({
        resourceName: screenshotResourceName(
          pageId,
          snap.timestamp,
          screenshot
        ),
        get data() {
          return Buffer.from(screenshot, 'base64')
        }
      })
    }
    if (elements?.length) {
      out.push({
        resourceName: `${base}-elements.json`,
        get data() {
          return Buffer.from(JSON.stringify(elements), 'utf8')
        }
      })
    }
    if (snapshotText) {
      out.push({
        resourceName: `${base}-snapshot.txt`,
        get data() {
          return Buffer.from(snapshotText, 'utf8')
        }
      })
    }
  }
  return out
}

function frameForSnapshot(
  snap: ActionSnapshot,
  pageId: string,
  timestamp: number,
  viewport: { width: number; height: number }
): ScreencastFrameEvent {
  const base = `${pageId}-${snap.timestamp}`
  const frame: ScreencastFrameEvent = {
    type: 'screencast-frame',
    pageId,
    sha1: screenshotResourceName(pageId, snap.timestamp, snap.screenshot ?? ''),
    width: viewport.width,
    height: viewport.height,
    timestamp
  }
  if (snap.elements && snap.elements.length) {
    frame.elements = `${base}-elements.json`
  }
  if (snap.snapshotText) {
    frame.snapshot = `${base}-snapshot.txt`
  }
  return frame
}

/** Filmstrip events; the first snapshot is re-anchored to t=0 for pre-interaction state. */
export function buildFilmstripEvents(
  rawSnapshots: ActionSnapshot[],
  pageId: string,
  wallTime: number,
  viewport: { width: number; height: number }
): ScreencastFrameEvent[] {
  const snapshots = collapseByTimestamp(rawSnapshots)
  const firstSnap = snapshots.find((s) => s.screenshot)
  const events: ScreencastFrameEvent[] = []
  if (firstSnap) {
    events.push(frameForSnapshot(firstSnap, pageId, 0, viewport))
  }
  for (const snap of snapshots) {
    if (snap === firstSnap || !snap.screenshot) {
      continue
    }
    events.push(
      frameForSnapshot(
        snap,
        pageId,
        Math.max(0, snap.timestamp - wallTime),
        viewport
      )
    )
  }
  return events
}
