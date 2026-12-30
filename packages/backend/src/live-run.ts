/**
 * What `LIVE_API` answers from: the run the backend already accumulates for
 * the dashboard and Preserve & Rerun. Pure over that state, built on request,
 * so a coding agent reading a live run adds no work while tests stream.
 */

import {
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
import { freshRun } from './baseline/utils.js'
import { sliceRunByTest } from './trace-slice.js'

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
  waiting: boolean
): LiveTestStatus {
  const about = {
    uid: node.uid,
    title: node.fullTitle ?? node.title ?? node.uid,
    ...(node.file ? { file: node.file } : {}),
    preserved: preserved(node.uid),
    ...(parent ? { parent } : {})
  }
  if (waiting) {
    return { ...about, state: 'pending' }
  }
  return {
    ...about,
    state: node.state ?? 'pending',
    ...(node.error?.message ? { error: stripAnsi(node.error.message) } : {}),
    ...(node.start !== undefined ? { start: node.start } : {}),
    // An adapter may stamp a running test's end with its start.
    ...(node.end !== undefined && node.state !== 'running'
      ? { end: node.end }
      : {})
  }
}

function parentsOf(nodes: ActiveRun['nodes']): Map<string, string> {
  const parents = new Map<string, string>()
  for (const node of nodes.values()) {
    node.childUids.forEach((child) => parents.set(child, node.uid))
  }
  return parents
}

export function liveRunStatus(
  run: Readonly<ActiveRun>,
  preserved: (uid: string) => boolean,
  workerConnected: boolean,
  waitsForRerun: (uid: string) => boolean = () => false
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
  for (const node of run.nodes.values()) {
    if (node.kind === 'test') {
      const test = testStatus(
        node,
        preserved,
        parents.get(node.uid),
        waitsForRerun(node.uid)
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

/** One test's own part of the run, as its trace slice holds it, timed from the test's start like a preserved run; undefined for a uid with no finished window. */
export function testRun(
  run: Readonly<ActiveRun>,
  uid: string
): ActiveRun | undefined {
  // An adapter may stamp a running test's end with its start, which would slice it short.
  if (run.nodes.get(uid)?.state === 'running') {
    return undefined
  }
  const slice = sliceRunByTest(run).find((each) => each.uid === uid)
  return slice && { ...slice.run, startedAt: slice.node.start ?? run.startedAt }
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
