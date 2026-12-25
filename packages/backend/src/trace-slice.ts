/**
 * Split an accumulated run into one slice per test.
 *
 * `core/spec-trace-helpers.ts` cannot be reused here. It slices by index ranges
 * the adapter snapshots at each test boundary — possible only in-process, where
 * the code that knows a test started is the same code holding the arrays. The
 * backend accumulates asynchronously and learns about boundaries from the suite
 * tree, after the fact.
 *
 * So the split is by content instead: commands carry `testUid`, and every other
 * stream is timestamped, so a test's window bounds them. That is the more robust
 * half of the trade — an index snapshot taken a moment late silently attributes
 * rows to the wrong test, whereas a window is wrong only where tests genuinely
 * overlap, which one driver in one process cannot do.
 */

import { networkRequestWindow, orderEventTime } from '@wdio/devtools-shared'

import type { ActiveRun, TimeWindowNode } from './baseline/types.js'

/** One test's own view of the run. */
export interface RunSlice {
  uid: string
  title: string
  /** The node this came from, so retention reads the same state the tree has. */
  node: TimeWindowNode
  run: ActiveRun
}

interface IndexedWindow {
  start: number
  end: number
  sliceIndex: number
}

interface WindowIndex {
  windows: IndexedWindow[]
  prefixMaxEnd: number[]
}

function buildWindowIndex(
  tests: ReadonlyArray<{ start: number; end: number }>
): WindowIndex {
  const windows: IndexedWindow[] = []
  for (let sliceIndex = 0; sliceIndex < tests.length; sliceIndex++) {
    const t = tests[sliceIndex]!
    // A NaN bound makes every comparison false, so the window can never match
    // an item. Keep it out of the sorted index or it breaks binary search.
    if (Number.isNaN(t.start) || Number.isNaN(t.end)) {
      continue
    }
    windows.push({ start: t.start, end: t.end, sliceIndex })
  }
  windows.sort((a, b) => a.start - b.start || a.end - b.end)

  const prefixMaxEnd = new Array<number>(windows.length)
  let maxEnd = -Infinity
  for (let i = 0; i < windows.length; i++) {
    const end = windows[i]!.end
    if (end > maxEnd) {
      maxEnd = end
    }
    prefixMaxEnd[i] = maxEnd
  }
  return { windows, prefixMaxEnd }
}

/** Find the largest index `i` with `windows[i].start <= ts`, or -1 if none. */
function upperBoundStart(
  windows: readonly IndexedWindow[],
  ts: number
): number {
  let lo = 0
  let hi = windows.length - 1
  let result = -1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (windows[mid]!.start <= ts) {
      result = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return result
}

/**
 * Distribute a timestamped stream into per-test buckets in a single pass.
 *
 * Preserves exact original item order in each bucket and handles unsorted
 * items and overlapping or boundary-touching windows. An item inside the
 * current or next window takes the O(1) cursor fast path; any other item
 * costs a binary search plus a backward scan over every earlier window that
 * can still cover it (O(log T + k), where k is T when one long window spans
 * the run). The worst case is therefore O(E * T), not O(E).
 */
function distributeByWindow<T>(
  items: readonly T[],
  getTime: (item: T) => number | undefined,
  index: WindowIndex,
  buckets: T[][]
): void {
  const { windows, prefixMaxEnd } = index
  const n = windows.length
  if (n === 0) {
    return
  }
  let cursor = 0

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    const ts = getTime(item)
    if (ts === undefined || Number.isNaN(ts)) {
      continue
    }

    // Fast path for monotonic traces: if `ts` falls strictly inside the current
    // or next window with no overlapping neighbors, no binary search is needed.
    const curr = windows[cursor]!
    if (
      ts >= curr.start &&
      ts <= curr.end &&
      (cursor === 0 || prefixMaxEnd[cursor - 1]! < ts) &&
      (cursor + 1 === n || windows[cursor + 1]!.start > ts)
    ) {
      buckets[curr.sliceIndex]!.push(item)
      continue
    }
    if (cursor + 1 < n) {
      const next = windows[cursor + 1]!
      if (
        ts >= next.start &&
        ts <= next.end &&
        prefixMaxEnd[cursor]! < ts &&
        (cursor + 2 === n || windows[cursor + 2]!.start > ts)
      ) {
        cursor++
        buckets[next.sliceIndex]!.push(item)
        continue
      }
    }

    const hi = upperBoundStart(windows, ts)
    if (hi < 0 || prefixMaxEnd[hi]! < ts) {
      continue
    }
    cursor = hi
    for (let j = hi; j >= 0 && prefixMaxEnd[j]! >= ts; j--) {
      const w = windows[j]!
      if (ts <= w.end) {
        buckets[w.sliceIndex]!.push(item)
      }
    }
  }
}

/**
 * Every test that reported a usable window, in the order the tree lists them.
 *
 * A node missing `start` or `end` is skipped rather than given an open window:
 * an unbounded slice would swallow the whole run and be written once per test.
 */
export function sliceRunByTest(run: Readonly<ActiveRun>): RunSlice[] {
  const validTests: Array<{
    node: TimeWindowNode
    start: number
    end: number
  }> = []
  for (const node of run.nodes.values()) {
    if (node.kind !== 'test') {
      continue
    }
    const { start, end } = node
    if (start === undefined || end === undefined || end < start) {
      continue
    }
    validTests.push({ node, start, end })
  }
  if (validTests.length === 0) {
    return []
  }

  const count = validTests.length
  const commandsBySlice: ActiveRun['commands'][] = Array.from(
    { length: count },
    () => []
  )
  const commandsByUid = new Map<string, ActiveRun['commands'][]>()
  for (let i = 0; i < count; i++) {
    const uid = validTests[i]!.node.uid
    let list = commandsByUid.get(uid)
    if (!list) {
      list = []
      commandsByUid.set(uid, list)
    }
    list.push(commandsBySlice[i]!)
  }
  // Commands are attributed rather than windowed: the adapter stamped which
  // test each one belongs to, which beats inferring it from a clock.
  for (let i = 0; i < run.commands.length; i++) {
    const cmd = run.commands[i]!
    const targets =
      cmd.testUid !== undefined ? commandsByUid.get(cmd.testUid) : undefined
    if (targets) {
      for (let j = 0; j < targets.length; j++) {
        targets[j]!.push(cmd)
      }
    }
  }

  const windowIndex = buildWindowIndex(validTests)
  const consoleLogsBySlice: ActiveRun['consoleLogs'][] = Array.from(
    { length: count },
    () => []
  )
  const networkRequestsBySlice: ActiveRun['networkRequests'][] = Array.from(
    { length: count },
    () => []
  )
  const mutationsBySlice: ActiveRun['mutations'][] = Array.from(
    { length: count },
    () => []
  )
  const orderEventsBySlice: ActiveRun['orderEvents'][] = Array.from(
    { length: count },
    () => []
  )
  const actionSnapshotsBySlice: ActiveRun['actionSnapshots'][] = Array.from(
    { length: count },
    () => []
  )
  const screencastFramesBySlice: ActiveRun['screencastFrames'][] = Array.from(
    { length: count },
    () => []
  )

  distributeByWindow(
    run.consoleLogs,
    (e) => e.timestamp,
    windowIndex,
    consoleLogsBySlice
  )
  distributeByWindow(
    run.networkRequests,
    (e) => networkRequestWindow(e).start,
    windowIndex,
    networkRequestsBySlice
  )
  distributeByWindow(
    run.mutations,
    (e) => e.timestamp,
    windowIndex,
    mutationsBySlice
  )
  distributeByWindow(
    run.orderEvents,
    orderEventTime,
    windowIndex,
    orderEventsBySlice
  )
  distributeByWindow(
    run.actionSnapshots,
    (e) => e.timestamp,
    windowIndex,
    actionSnapshotsBySlice
  )
  distributeByWindow(
    run.screencastFrames,
    (e) => e.timestamp,
    windowIndex,
    screencastFramesBySlice
  )

  const slices: RunSlice[] = new Array(count)
  for (let i = 0; i < count; i++) {
    const { node } = validTests[i]!
    slices[i] = {
      uid: node.uid,
      title: node.title ?? node.fullTitle ?? node.uid,
      node,
      run: {
        ...run,
        commands: commandsBySlice[i]!,
        consoleLogs: consoleLogsBySlice[i]!,
        networkRequests: networkRequestsBySlice[i]!,
        mutations: mutationsBySlice[i]!,
        orderEvents: orderEventsBySlice[i]!,
        actionSnapshots: actionSnapshotsBySlice[i]!,
        screencastFrames: screencastFramesBySlice[i]!,
        // Shared, not sliced: the Source tab needs the file a command points at,
        // and a run's sources are small next to its frames.
        sources: run.sources,
        // Only this test, so the slice's own trace carries one group rather
        // than opening groups for tests whose rows are not in it.
        nodes: new Map([[node.uid, node]])
      }
    }
  }
  return slices
}
