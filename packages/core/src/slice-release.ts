/**
 * Frees the captures that only already-written trace slices needed.
 *
 * A slice is cut from session-wide arrays by index (`SpecRange`) and from the
 * time-windowed captures by wall clock, and nothing before a slice's own start
 * is ever read for it. So once a slice is written, everything before the
 * oldest slice still to be written belongs to no future trace. Without this,
 * per-test and per-spec traces kept every capture of the session until it
 * ended, and a long run grew the heap until it ran out of memory.
 *
 * The slice written last is kept whole even when it is done: an adapter's
 * per-test video and Allure attach read its frames and snapshots after the
 * flush, and the next drain's anchor inference reads its commands.
 */

import type { ActionSnapshot, ScreencastFrame } from '@wdio/devtools-shared'
import type { TraceCapturer } from '@wdio/devtools-trace/trace-exporter'
import type { SpecRange } from './spec-trace-helpers.js'

/** How much of each capture list belongs only to written slices. */
export interface ReleasePoint {
  commands: number
  console: number
  network: number
  mutations: number
  traceLogs: number
  /** Epoch ms; time-windowed captures stamped before it belong only to written slices. */
  time: number
}

/** A capturer that can drop the front of its lists and fix its own indices into them. */
export interface ReleasableCapturer {
  releaseBefore(point: ReleasePoint): void
}

export interface SliceReleaseInput {
  /** The adapter's live range list; its indices are shifted by what is freed. */
  ranges: SpecRange[]
  /** Without `releaseBefore` nothing is freed, since the ranges' indices would no longer match. */
  capturer: TraceCapturer & Partial<ReleasableCapturer>
  /** The adapter's own lists, edited in place. */
  actionSnapshots?: ActionSnapshot[]
  accumulatedFrames?: ScreencastFrame[]
  pendingCaptures?: unknown[]
}

/** Remove, in place, the items stamped before `time`. */
function removeBefore<T extends { timestamp: number }>(
  items: T[] | undefined,
  time: number
): void {
  if (!items) {
    return
  }
  let kept = 0
  for (const item of items) {
    if (item.timestamp >= time) {
      items[kept++] = item
    }
  }
  items.length = kept
}

/**
 * How far time-windowed captures can go: up to the last command freed, and
 * never past the kept slice's own start. The gap between the two stays,
 * because a per-test video starts at the test's start, which can come before
 * its slice opened (Selenium records the first test's boundary only once the
 * driver exists). With no command freed, nothing time-windowed is.
 */
function releaseTime(range: SpecRange, capturer: TraceCapturer): number {
  const lastFreed = capturer.commandsLog[range.commandStartIdx - 1]
  if (!lastFreed) {
    return 0
  }
  const first = capturer.commandsLog[range.commandStartIdx]
  const times = [
    lastFreed.timestamp,
    range.openedAt,
    first?.startTime ?? first?.timestamp
  ].filter((t): t is number => t !== undefined)
  return Math.min(...times)
}

function releasePointOf(
  range: SpecRange,
  capturer: TraceCapturer
): ReleasePoint {
  return {
    commands: range.commandStartIdx,
    console: range.consoleStartIdx,
    network: range.networkStartIdx,
    mutations: range.mutationStartIdx,
    traceLogs: range.traceLogStartIdx,
    time: releaseTime(range, capturer)
  }
}

/** Shift every range's indices down by what was freed before them. */
function rebaseRanges(
  ranges: SpecRange[],
  point: ReleasePoint,
  captures: number
): void {
  const less = (index: number, by: number) => Math.max(0, index - by)
  for (const range of ranges) {
    range.commandStartIdx = less(range.commandStartIdx, point.commands)
    range.consoleStartIdx = less(range.consoleStartIdx, point.console)
    range.networkStartIdx = less(range.networkStartIdx, point.network)
    range.mutationStartIdx = less(range.mutationStartIdx, point.mutations)
    range.traceLogStartIdx = less(range.traceLogStartIdx, point.traceLogs)
    if (range.captureStartIdx !== undefined) {
      range.captureStartIdx = less(range.captureStartIdx, captures)
    }
  }
}

/**
 * Free what only written slices needed: the oldest range not yet written, or
 * the last range when every one is, marks where kept data begins. Call after a
 * slice's flush has finished.
 */
export function releaseWrittenSlices(input: SliceReleaseInput): void {
  const { ranges, capturer } = input
  if (!capturer.releaseBefore) {
    return
  }
  const keepFrom = ranges.find(
    (range, i) => !range.written || i === ranges.length - 1
  )
  if (!keepFrom) {
    return
  }
  const point = releasePointOf(keepFrom, capturer)
  // Only an adapter that hands its capture list over has indices into it to shift.
  const captures = input.pendingCaptures ? (keepFrom.captureStartIdx ?? 0) : 0
  capturer.releaseBefore(point)
  input.pendingCaptures?.splice(0, captures)
  rebaseRanges(ranges, point, captures)
  removeBefore(input.actionSnapshots, point.time)
  removeBefore(input.accumulatedFrames, point.time)
}
