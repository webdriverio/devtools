/**
 * What `LIVE_API` answers from: the run the backend already accumulates for
 * the dashboard and Preserve & Rerun. Pure over that state, built on request,
 * so a coding agent reading a live run adds no work while tests stream.
 */

import {
  failedCommands,
  resolveRunCapabilities,
  runnerOf,
  runPayload,
  SINGLE_TEST_REFUSAL,
  stripAnsi,
  specFileOf,
  SUITE_REFUSAL,
  type LiveRunStatus,
  type LiveTestStatus,
  type Metadata,
  type PreservedAttempt,
  type RunnerRequestBody,
  type TestStatus
} from '@wdio/devtools-shared'

import type { ActiveRun, TimeWindowNode } from './baseline/types.js'
import { deriveState, freshRun, subtreeOf } from './baseline/utils.js'
import { namedForRows, parentsOf, rowNodes } from './live-tree.js'
import { sliceRun } from './trace-slice.js'

const STATE_ORDER: Record<TestStatus, number> = {
  failed: 0,
  running: 1,
  passed: 2,
  skipped: 2,
  pending: 2
}

function testStatus(
  node: TimeWindowNode,
  preserved: (uid: string) => boolean,
  parent: string | undefined,
  rowError: string | undefined
): LiveTestStatus {
  const error =
    node.error?.message || (node.state === 'failed' ? rowError : undefined)
  return {
    uid: node.uid,
    title: node.fullTitle ?? node.title ?? node.uid,
    ...(node.file ? { file: node.file } : {}),
    state: node.state ?? 'pending',
    ...(error ? { error: stripAnsi(error) } : {}),
    ...(node.start !== undefined ? { start: node.start } : {}),
    // An adapter may stamp a running test's end with its start.
    ...(node.end !== undefined && node.state !== 'running'
      ? { end: node.end }
      : {}),
    preserved: preserved(node.uid),
    ...(parent ? { parent } : {})
  }
}

/** The error of each test's last failed row, for an adapter that reports the outcome alone. */
function rowErrors(run: Readonly<ActiveRun>): Map<string, string> {
  const errors = new Map<string, string>()
  const failed = failedCommands(run.commands).filter(
    (row) => row.error?.message
  )
  if (failed.length) {
    const nodeOf = rowNodes(run)
    for (const row of failed) {
      errors.set(nodeOf(row)?.uid ?? '', row.error!.message)
    }
  }
  return errors
}

export function liveRunStatus(
  run: Readonly<ActiveRun>,
  preserved: (uid: string) => boolean,
  workerConnected: boolean
): LiveRunStatus {
  const counts: Record<TestStatus, number> = {
    passed: 0,
    failed: 0,
    skipped: 0,
    pending: 0,
    running: 0
  }
  const tests: LiveTestStatus[] = []
  const parents = parentsOf(run.nodes)
  const errors = rowErrors(run)
  for (const node of run.nodes.values()) {
    if (node.kind === 'test') {
      const test = testStatus(
        node,
        preserved,
        parents.get(node.uid),
        errors.get(node.uid)
      )
      counts[test.state]++
      tests.push(test)
    }
  }
  tests.sort(
    (a, b) =>
      STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
      (a.start ?? Infinity) - (b.start ?? Infinity)
  )
  const framework = runnerOf(run.metadata)
  return {
    startedAt: run.startedAt,
    workerConnected,
    ...(framework ? { framework } : {}),
    counts,
    tests
  }
}

/** Whether any test of the subtree still runs: a suite counts as failed from its first failed test on. */
const isUnfinished = (
  node: TimeWindowNode,
  subtree: readonly TimeWindowNode[],
  nodes: ActiveRun['nodes']
): boolean =>
  deriveState(node, nodes) === 'running' ||
  subtree.some(({ kind, state }) => kind === 'test' && state === 'running')

/** The part of the run that belongs to one test, step or suite, timed from its start like a preserved run; undefined for a uid that has not finished. */
export function testRun(
  run: Readonly<ActiveRun>,
  uid: string
): ActiveRun | undefined {
  const node = run.nodes.get(uid)
  if (!node) {
    return undefined
  }
  const subtree = subtreeOf(node, run.nodes)
  // An adapter may stamp a running test's end with its start, which would slice it short.
  if (isUnfinished(node, subtree, run.nodes)) {
    return undefined
  }
  const starts = subtree.flatMap(({ start }) => start ?? [])
  const ends = subtree.flatMap(({ end }) => end ?? [])
  if (!starts.length || !ends.length) {
    return undefined
  }
  const window = { start: Math.min(...starts), end: Math.max(...ends) }
  const nodeOf = rowNodes(run)
  const own = new Set(subtree)
  const commands = run.commands.filter((row) => {
    const at = nodeOf(row)
    return at !== undefined && own.has(at)
  })
  const named = namedForRows({ commands, nodes: run.nodes }, nodeOf, own)
  const ids = new Set(commands.flatMap((row) => [row.testUid, row.stepUid]))
  // Without the other tests: the trace shows a failed one without rows too.
  const nodes = new Map(
    [...named].filter(
      ([id, entry]) => entry.kind !== 'test' || own.has(entry) || ids.has(id)
    )
  )
  return {
    ...sliceRun(run, commands, window, nodes, subtree),
    startedAt: window.start
  }
}

/** A preserved attempt in the accumulator's shape, so the same writer builds its zip. */
export function preservedRun(
  attempt: PreservedAttempt,
  metadata: Metadata | undefined
): ActiveRun {
  const { test } = attempt
  return {
    ...freshRun(),
    startedAt: attempt.window.start,
    commands: attempt.commands,
    consoleLogs: attempt.consoleLogs,
    networkRequests: attempt.networkRequests,
    mutations: attempt.mutations as ActiveRun['mutations'],
    sources: attempt.sources,
    orderEvents: attempt.orderEvents ?? [],
    ...(metadata ? { metadata } : {}),
    nodes: new Map([
      [
        attempt.testUid,
        {
          uid: attempt.testUid,
          kind: 'test',
          title: test.title,
          fullTitle: test.fullTitle,
          file: test.file,
          callSource: test.callSource,
          start: test.start ?? attempt.window.start,
          end: test.end ?? attempt.window.end,
          state: test.state,
          error: test.error,
          childUids: []
        }
      ]
    ])
  }
}

/** Why the run's framework cannot rerun this node on its own, as the dashboard refuses it; undefined when it can. */
export function rerunRefusal(
  node: TimeWindowNode,
  metadata: Metadata | undefined
): string | undefined {
  const capabilities = resolveRunCapabilities(metadata)
  if (node.kind === 'test') {
    return capabilities.canRunTests ? undefined : SINGLE_TEST_REFUSAL
  }
  return capabilities.canRunSuites ? undefined : SUITE_REFUSAL
}

// A suite whose children are suites is a feature-level container, which a Cucumber rerun runs whole.
function suiteType(
  node: TimeWindowNode,
  nodes: ActiveRun['nodes']
): string | undefined {
  if (node.kind !== 'suite') {
    return undefined
  }
  const childSuite = node.childUids.some(
    (uid) => nodes.get(uid)?.kind === 'suite'
  )
  return childSuite ? 'feature' : 'suite'
}

/** The request the dashboard's Rerun sends for this test or suite, built from what the backend holds of it. */
export function rerunRequest(
  node: TimeWindowNode,
  run: Pick<ActiveRun, 'metadata' | 'nodes'>
): RunnerRequestBody {
  const specFile = specFileOf({
    specFile: node.file,
    callSource: node.callSource
  })
  const type = suiteType(node, run.nodes)
  return runPayload(
    run.metadata,
    {
      uid: node.uid,
      entryType: node.kind,
      label: node.title ?? '',
      fullTitle:
        node.kind === 'suite'
          ? (node.title ?? '')
          : (node.fullTitle ?? node.title),
      ...(specFile ? { specFile } : {}),
      ...(node.callSource ? { callSource: node.callSource } : {}),
      ...(node.featureFile ? { featureFile: node.featureFile } : {}),
      ...(node.featureLine !== undefined
        ? { featureLine: node.featureLine }
        : {}),
      ...(type ? { suiteType: type } : {})
    },
    false
  )
}
