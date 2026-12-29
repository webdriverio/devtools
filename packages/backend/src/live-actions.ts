/**
 * What `LIVE_API` and the dashboard's MCP tools do, once: pick the run a
 * request names, build its zip, and rerun a test as the dashboard's Rerun does.
 */

import type { FastifyInstance } from 'fastify'
import {
  BASELINE_API,
  resolveRunCapabilities,
  RUN_ALL_REFUSAL,
  RUN_ALL_UID,
  runPayload,
  TESTS_API,
  type LiveRerunRequest,
  type Metadata,
  type PreservedAttempt
} from '@wdio/devtools-shared'

import type { ActiveRun } from './baseline/types.js'
import {
  preservedRun,
  rerunRefusal,
  rerunRequest,
  testRun
} from './live-run.js'
import { withPageTexts } from './live-page-text.js'
import { namedForRows, rowNodes } from './live-tree.js'
import { activeRunTraceBytes, hasExportableData } from './trace-export.js'

/** What the live routes and tools read: the run and its preserved attempts, as `baselineStore` holds them. */
export interface LiveRouteDeps {
  activeRun: () => Readonly<ActiveRun>
  get: (uid: string) => PreservedAttempt | undefined
  /** The page changes a preserved attempt's own ones go on from. */
  pageBefore: (uid: string) => ActiveRun['mutations']
}

/** Which run a request names: the whole run, one finished test, or that test's preserved run. */
export interface LiveRunQuery {
  uid?: string
  baseline?: boolean
}

/** An answer to give the caller, with its HTTP status. */
export interface LiveOutcome<T> {
  code: number
  body: T | { error: string }
}

const LIVE_SESSION = 'live'

async function runFor(
  { uid, baseline }: LiveRunQuery,
  deps: LiveRouteDeps
): Promise<Readonly<ActiveRun> | undefined> {
  const run = deps.activeRun()
  if (!uid) {
    const named = { ...run, nodes: namedForRows(run, rowNodes(run)) }
    return withPageTexts(named, run, 'failures')
  }
  if (baseline) {
    const attempt = deps.get(uid)
    const preserved = attempt && preservedRun(attempt, run.metadata)
    if (!preserved) {
      return undefined
    }
    const mutations = [...deps.pageBefore(uid), ...preserved.mutations]
    return withPageTexts(preserved, { ...preserved, mutations }, 'every row')
  }
  const test = testRun(run, uid)
  return test && withPageTexts(test, run, 'every row')
}

/** The zip of the run a query names, built now; an error when there is nothing to build. */
export async function liveTraceBytes(
  query: LiveRunQuery,
  deps: LiveRouteDeps
): Promise<LiveOutcome<Buffer>> {
  const run = await runFor(query, deps)
  if (!run) {
    return {
      code: 404,
      body: {
        error: query.baseline
          ? 'No preserved run for this uid'
          : 'No finished test or suite with this uid'
      }
    }
  }
  if (!hasExportableData(run)) {
    return { code: 404, body: { error: 'Nothing captured yet' } }
  }
  return {
    code: 200,
    body: await activeRunTraceBytes(
      run,
      run.metadata?.sessionId ?? LIVE_SESSION
    )
  }
}

async function post(
  s: FastifyInstance,
  url: string,
  payload: object
): Promise<LiveOutcome<never> | undefined> {
  const response = await s.inject({ method: 'POST', url, payload })
  return response.statusCode < 400
    ? undefined
    : {
        code: response.statusCode,
        body: response.json<{ error: string }>()
      }
}

/** Runs every test with the request the dashboard's Run All sends; refused where the dashboard refuses it. */
async function liveRunAll(
  s: FastifyInstance,
  metadata: Metadata | undefined,
  preserve: boolean
): Promise<LiveOutcome<{ ok: true }>> {
  if (preserve) {
    return {
      code: 400,
      body: { error: 'Preserve one test or suite; Run All keeps nothing' }
    }
  }
  if (!resolveRunCapabilities(metadata).canRunAll) {
    return { code: 409, body: { error: RUN_ALL_REFUSAL } }
  }
  const detail = { uid: RUN_ALL_UID, entryType: 'suite' as const }
  const refused = await post(s, TESTS_API.run, {
    ...runPayload(metadata, detail, true),
    preserveBaseline: false
  })
  return refused ?? { code: 200, body: { ok: true } }
}

/** Reruns a test or suite with the request the dashboard's Rerun sends, preserving it first for Preserve & Rerun; refused where the dashboard refuses it. */
export async function liveRerun(
  s: FastifyInstance,
  request: Partial<LiveRerunRequest>,
  deps: LiveRouteDeps
): Promise<LiveOutcome<{ ok: true }>> {
  const { testUid, preserve, replayNetwork } = request
  if (typeof testUid !== 'string' || (replayNetwork && !preserve)) {
    return {
      code: 400,
      body: { error: 'testUid required; replayNetwork needs preserve' }
    }
  }
  const run = deps.activeRun()
  if (testUid === RUN_ALL_UID) {
    return liveRunAll(s, run.metadata, Boolean(preserve))
  }
  const node = run.nodes.get(testUid)
  if (!node) {
    return { code: 404, body: { error: 'No test or suite with this uid' } }
  }
  const refusal = rerunRefusal(node, run.metadata)
  if (refusal) {
    return { code: 409, body: { error: refusal } }
  }
  // The same two calls the dashboard's Preserve & Rerun makes, so the dashboard shows the comparison too.
  const preserveRefused =
    preserve &&
    (await post(s, BASELINE_API.preserve, { testUid, scope: node.kind }))
  if (preserveRefused) {
    return preserveRefused
  }
  const runRefused = await post(s, TESTS_API.run, {
    ...rerunRequest(node, run),
    preserveBaseline: Boolean(preserve),
    ...(replayNetwork ? { replayFrom: testUid } : {})
  })
  return runRefused ?? { code: 200, body: { ok: true } }
}

/** Stops a rerun the dashboard or an agent started, as the dashboard's Stop does. */
export async function liveStop(s: FastifyInstance): Promise<void> {
  await s.inject({ method: 'POST', url: TESTS_API.stop })
}
