import fs from 'node:fs'

import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest
} from 'fastify'
import staticServer from '@fastify/static'
import rateLimit from '@fastify/rate-limit'
import websocket from '@fastify/websocket'
import getPort from 'get-port'
import logger from '@wdio/logger'
import { WebSocket } from 'ws'

import { getCollectorSource, getDevtoolsApp } from './utils.js'
import { DEFAULT_PORT } from './constants.js'
import { testRunner } from './runner.js'
import { baselineStore } from './baselineStore.js'
import { replayOrder } from './baseline/replay-order.js'
import { replayRequests, replayResponses } from './baseline/replay-responses.js'
import { baselineSavedMessage } from './baseline/saved-message.js'
import { createWorkerMessageHandler } from './worker-message-handler.js'
import { resolveByteRange } from './video-range.js'
import { enableDashboardMcp } from './mcp/enable.js'
import { registerTraceRoutes, type TraceServe } from './trace-routes.js'
import { SaveWatcher, type SavedFile } from './save-watcher.js'
import { testsByFile } from './baseline/known-tests.js'
import { renamedIn, testFilesOf } from './baseline/saved-names.js'
import { IdleExit, type IdleExitOptions } from './idle-exit.js'
import { onlyLocalCallers } from './local-caller.js'
import { registerPageResourceRoute } from './page-resource-route.js'
import { TestedSites } from './private-sites.js'
import {
  isWatchOn,
  isParallelCount,
  BASELINE_API,
  TESTS_API,
  BASELINE_WS_SCOPE,
  RUNNER_ENV,
  COLLECTOR_API,
  COLLECTOR_CONTENT_TYPE,
  ELEMENT_SCRIPTS_API,
  ELEMENT_SCRIPTS_CONTENT_TYPE,
  NOTHING_TO_REPLAY,
  NOTHING_TO_REPLAY_STATUS,
  RUN_OVERTAKEN_STATUS,
  buildElementScripts,
  buildPageScripts,
  isTestRunnerId,
  PAGE_SCRIPTS_API,
  PAGE_SCRIPTS_CONTENT_TYPE,
  WORKER_WS_QUERY,
  WS_PATHS,
  WS_SCOPE,
  type BaselinePreserveRequest,
  type BaselineClearRequest,
  type WarmRerunHandler,
  type BaselineGetParams,
  type BaselineGetQuery,
  type BaselineResponsesResponse,
  type BaselineClearedWsPayload,
  type PreservedAttempt,
  type RunnerRequestBody,
  type RunPlanWsPayload,
  type SocketMessage,
  type TestStoppedWsPayload,
  dashboardSocketSource,
  playerCsp
} from '@wdio/devtools-shared'

let server: FastifyInstance | undefined

/** With `trace` or `traceRun` set, the server runs in trace-serve mode for
 *  `pnpm show-trace` and no worker ever connects. */
interface DevtoolsBackendOptions extends TraceServe {
  port?: number
  hostname?: string
  /** For a backend nothing else will stop: told when no dashboard or test process remains. */
  idleExit?: IdleExitOptions
  /** Serve the dashboard's tools to an AI over MCP, and record where it runs for `devtools-mcp`. */
  mcp?: boolean
}

const log = logger('@wdio/devtools-backend')
const clients = new Set<WebSocket>()
const workers = new Set<WebSocket>()
let idleExit = new IdleExit()

// Notify the worker when a UI client connects so the plugin can unblock
// Builder.build() instead of finishing the run before the dashboard appears.
//
// `parentWorkerSocket` is the long-lived worker (the original test runner
// holding the keep-alive on shutdown). `workerSocket` tracks whichever worker
// most recently connected — typically a rerun child while it runs. Outbound
// signals like `clientDisconnected` go to the PARENT, otherwise a closed
// rerun-child leaves the parent unreachable and `clientDisconnected` is lost.
let workerSocket: WebSocket | undefined
let parentWorkerSocket: WebSocket | undefined

// Run the accumulated state belongs to. Compared against each connecting
// worker's `runId` so a new spec's worker is told apart from a new run.
let activeRunId: string | undefined

// Removes this dashboard's record for `devtools-mcp` when it stops.
let forgetDashboard: (() => void) | undefined

// sessionId → absolute path of the encoded .webm; queried by /api/video/:sessionId.
const videoRegistry = new Map<string, string>()

// Replay buffer for clients connecting after the worker has already streamed.
// Required for plugins where the dashboard window spawns asynchronously and
// may attach after a fast run has already completed.
const MESSAGE_BUFFER_LIMIT = 10000
const messageBuffer: string[] = []
const testedSites = new TestedSites()
/** What the last rerun was of; undefined when it was of every test. */
let rerunUids: string[] | undefined
let workerConnections = 0

/** What the run is still to do, for a dashboard that opens later. Kept beside the replay buffer, which a run's first worker empties. */
let runPlan: string | undefined

function sendToClients(message: string): void {
  clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message)
    }
  })
}

export function broadcastToClients(message: string) {
  messageBuffer.push(message)
  if (messageBuffer.length > MESSAGE_BUFFER_LIMIT) {
    messageBuffer.shift()
  }
  sendToClients(message)
}

/** Tells every dashboard how many tests the run will have, or, with no files, that it is over. */
export function announceRunPlan(data: RunPlanWsPayload): void {
  const message: SocketMessage<typeof WS_SCOPE.runPlan> = {
    scope: WS_SCOPE.runPlan,
    data
  }
  runPlan = data.files && JSON.stringify(message)
  sendToClients(JSON.stringify(message))
}

let runAlls = 0

/** Announces the tests a Run all runs again, which its runner, started as a rerun, does not; answers what to call once it is over. */
function planRunAll(): () => void {
  const run = ++runAlls
  announceRunPlan({ files: testsByFile(baselineStore.activeRun().nodes) })
  return () => {
    // Another Run all may have taken its place.
    if (run === runAlls) {
      announceRunPlan({})
    }
  }
}

// Set by the first rerun a dashboard starts: until then a save has nothing to run again.
let saveWatcher: SaveWatcher | undefined
let saves = 0
let lastSaveRun = 0

function watchSources(files: Iterable<string>): void {
  saveWatcher?.watch(files, process.env[RUNNER_ENV.RUNNER_CWD] || process.cwd())
}

function watchForReruns(): void {
  const { metadata, sources, nodes } = baselineStore.activeRun()
  if (isWatchOn(metadata)) {
    saveWatcher ??= new SaveWatcher(announceSave)
    watchSources([...Object.keys(sources), ...testFilesOf(nodes)])
  }
}

// Past the replay buffer: a dashboard opened later must not act on an old save.
function announceSave({ before, after, ...file }: SavedFile): void {
  const renamed = renamedIn(baselineStore.activeRun().nodes, before, after)
  const data = { ...file, renamed, save: ++saves }
  const message: SocketMessage<'fileSaved'> = {
    scope: WS_SCOPE.fileSaved,
    data
  }
  sendToClients(JSON.stringify(message))
}

function replayBufferedMessages(socket: WebSocket) {
  for (const msg of messageBuffer) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(msg)
    }
  }
}

function serveVideo(
  sessionId: string,
  request: FastifyRequest,
  reply: FastifyReply
) {
  const videoPath = videoRegistry.get(sessionId)
  if (!videoPath) {
    return reply.code(404).send({ error: 'Video not found' })
  }
  if (!fs.existsSync(videoPath)) {
    return reply.code(404).send({ error: 'Video file missing from disk' })
  }
  const total = fs.statSync(videoPath).size
  reply.header('Content-Type', 'video/webm')
  // Range support is what makes the <video> seekable — without a 206 the
  // browser plays linearly but `video.seekable` stays empty and any
  // currentTime set snaps back to 0. The scrubber/markers depend on it.
  reply.header('Accept-Ranges', 'bytes')

  const range = resolveByteRange(request.headers.range, total)
  if (range.kind === 'unsatisfiable') {
    return reply.code(416).header('Content-Range', `bytes */${total}`).send()
  }
  if (range.kind === 'full') {
    reply.header('Content-Length', total)
    return reply.send(fs.createReadStream(videoPath))
  }
  const { start, end } = range
  return reply
    .code(206)
    .header('Content-Range', `bytes ${start}-${end}/${total}`)
    .header('Content-Length', end - start + 1)
    .send(fs.createReadStream(videoPath, { start, end }))
}

/** Why a replayed rerun cannot start: no preserved run, or nothing in it this browser will be served. */
function replayRefusal(
  replayFrom: string | undefined
): { code: number; error: string } | undefined {
  if (!replayFrom) {
    return undefined
  }
  const baseline = baselineStore.get(replayFrom)
  if (!baseline) {
    return {
      code: 409,
      error: 'No preserved run to replay for the requested uid'
    }
  }
  const failures = replayRequests(baseline).some(
    ({ failed, beforeTest }) => failed && !beforeTest
  )
  return failures || replayResponses(baseline).length > 0
    ? undefined
    : { code: NOTHING_TO_REPLAY_STATUS, error: NOTHING_TO_REPLAY }
}

/** What a request runs: the entry it names, or those of its groups. Run all is one entry, the whole tree. */
const entriesOf = (body: RunnerRequestBody): RunnerRequestBody[] =>
  (!body.runAll && body.groups?.flat()) || [body]

const isRunnable = (body: RunnerRequestBody | undefined): boolean =>
  Boolean(body?.uid && body.entryType)

function isRunRequest(body: RunnerRequestBody): boolean {
  const { groups, parallel } = body ?? {}
  return (
    isRunnable(body) &&
    (parallel === undefined || isParallelCount(parallel)) &&
    (groups === undefined ||
      (Array.isArray(groups) &&
        groups.length > 0 &&
        groups.every(
          (group) =>
            Array.isArray(group) && group.length > 0 && group.every(isRunnable)
        )))
  )
}

async function handleTestRun(
  body: RunnerRequestBody,
  host: string,
  port: number,
  reply: FastifyReply
): Promise<FastifyReply> {
  if (!isRunRequest(body)) {
    return reply.code(400).send({ error: 'Invalid run payload' })
  }
  if (body.save !== undefined && body.save <= lastSaveRun) {
    return reply.send({ ok: true })
  }
  const refusal = replayRefusal(body.replayFrom)
  if (refusal) {
    return reply.code(refusal.code).send({ error: refusal.error })
  }
  if (body.afterRun && !(await testRunner.rerunEnded())) {
    return reply
      .code(RUN_OVERTAKEN_STATUS)
      .send({ error: 'The run was stopped, or another one started' })
  }
  lastSaveRun = body.save ?? lastSaveRun
  if (testRunner.rerunning) {
    // This run takes its place, and may leave out tests that one had yet to run.
    broadcastTestStopped({ uids: rerunUids })
  }
  // Printed rather than logged, so it survives a config `logLevel`: a rerun that filters to
  // nothing reports only "spec skipped", and these fields are what decide the filter.
  for (const entry of entriesOf(body)) {
    process.stdout.write(
      `Rerun ${JSON.stringify({ type: entry.entryType, title: entry.fullTitle, spec: entry.specFile, framework: entry.framework, uid: entry.uid })}\n`
    )
  }
  // Broadcast a clear so popouts (which only see WS events) wipe too.
  // `runStart` says this clear is a run beginning rather than one entry
  // resetting mid-run, which the receiver cannot tell from the uid alone.
  broadcastToClients(
    JSON.stringify({
      scope: WS_SCOPE.clearExecutionData,
      data: {
        ...(body.groups && !body.runAll
          ? {
              entries: entriesOf(body).map(({ uid, entryType }) => ({
                uid,
                entryType
              }))
            }
          : { uid: body.uid, entryType: body.entryType }),
        runStart: true
      }
    })
  )
  // Plain Rerun hides the Compare tab by dropping all baselines.
  if (!body.preserveBaseline && !body.replayFrom) {
    const clearedUids = baselineStore.clearAll()
    for (const testUid of clearedUids) {
      broadcastToClients(
        JSON.stringify({
          scope: BASELINE_WS_SCOPE.cleared,
          data: { testUid }
        })
      )
    }
  }
  watchForReruns()
  // Tracked before the run starts, so a rerun that ends quickly still records its outcome.
  baselineStore.trackRerun(body.uid, rerunKind(body))
  rerunUids = body.runAll ? undefined : entriesOf(body).map(({ uid }) => uid)
  testRunner.rerun = baselineStore.owners.start(
    rerunUids,
    baselineStore.activeRun().nodes
  )
  const planEnds = body.runAll ? planRunAll() : undefined
  try {
    await testRunner.run({ ...body, devtoolsHost: host, devtoolsPort: port })
    void testRunner.ended?.then(planEnds)
    markRerunKind(body)
    return reply.send({ ok: true })
  } catch (error) {
    planEnds?.()
    baselineStore.untrackRerun()
    baselineStore.owners.release()
    log.error(`Failed to start test run: ${(error as Error).message}`)
    return reply.code(500).send({ error: (error as Error).message })
  }
}

function registerTestRoutes(
  s: FastifyInstance,
  host: string,
  port: number
): void {
  s.post(
    TESTS_API.run,
    (request: FastifyRequest<{ Body: RunnerRequestBody }>, reply) =>
      handleTestRun(request.body, host, port, reply)
  )

  s.post(TESTS_API.stop, async (_request, reply) => {
    stopRun()
    reply.send({ ok: true })
  })

  testRunner.onEarlyExit((reason) =>
    broadcastTestStopped({ reason, uids: rerunUids })
  )
}

function stopRun(): void {
  // It stops the rerun alone, beside which the run it came from may go on.
  const uids = testRunner.rerunning ? rerunUids : undefined
  testRunner.stop()
  if (!uids) {
    announceRunPlan({})
  }
  broadcastTestStopped({ uids })
}

function broadcastTestStopped(
  why: Pick<TestStoppedWsPayload, 'reason' | 'uids'>
): void {
  const message: SocketMessage<'testStopped'> = {
    scope: WS_SCOPE.testStopped,
    data: {
      stopped: true,
      timestamp: Date.now(),
      ...why
    }
  }
  broadcastToClients(JSON.stringify(message))
}

async function handleBaselinePreserve(
  body: Partial<BaselinePreserveRequest>,
  reply: FastifyReply
): Promise<FastifyReply> {
  const { testUid, scope } = body || {}
  if (!testUid || (scope !== 'test' && scope !== 'suite')) {
    return reply.code(400).send({
      error: 'Invalid preserve payload: testUid and scope required'
    })
  }
  const attempt = baselineStore.preserve(testUid, scope)
  if (!attempt) {
    return reply
      .code(409)
      .send({ error: 'No captured data for the requested uid' })
  }
  broadcastBaselineSaved(attempt)
  return reply.send({ ok: true, attempt })
}

/** Once a rerun of a preserved test has started, its baseline says on every dashboard whether that rerun was launched to replay the network (requested, not confirmed: the worker falls back to the server without telling the backend). */
function markRerunKind(body: RunnerRequestBody): void {
  const replayed = rerunKind(body)
  if (replayed === undefined) {
    return
  }
  const marked = baselineStore.setNetworkReplayed(body.uid, replayed)
  if (marked) {
    broadcastBaselineSaved(marked)
  }
}

/** Whether a run against a baseline replays its network; undefined for a plain run, and for one of several tests, which Compare has no place for. */
function rerunKind(body: RunnerRequestBody): boolean | undefined {
  if (body.groups || (!body.preserveBaseline && !body.replayFrom)) {
    return undefined
  }
  return Boolean(body.replayFrom)
}

function broadcastBaselineSaved(attempt: PreservedAttempt): void {
  broadcastToClients(baselineSavedMessage(attempt))
}

async function handleBaselineClear(
  body: Partial<BaselineClearRequest>,
  reply: FastifyReply
): Promise<FastifyReply> {
  const { testUid } = body || {}
  if (!testUid) {
    return reply.code(400).send({ error: 'testUid required' })
  }
  const removed = baselineStore.clear(testUid)
  if (removed) {
    const payload: BaselineClearedWsPayload = { testUid }
    broadcastToClients(
      JSON.stringify({ scope: BASELINE_WS_SCOPE.cleared, data: payload })
    )
  }
  return reply.send({ ok: true, removed })
}

function registerBaselineRoutes(s: FastifyInstance): void {
  s.post(
    BASELINE_API.preserve,
    (
      request: FastifyRequest<{ Body: Partial<BaselinePreserveRequest> }>,
      reply
    ) => handleBaselinePreserve(request.body, reply)
  )
  s.post(
    BASELINE_API.clear,
    (request: FastifyRequest<{ Body: Partial<BaselineClearRequest> }>, reply) =>
      handleBaselineClear(request.body, reply)
  )
  s.get(
    BASELINE_API.get,
    async (
      request: FastifyRequest<{
        Params: BaselineGetParams
        Querystring: BaselineGetQuery
      }>,
      reply
    ) => {
      const { testUid } = request.params
      const scope = request.query.scope === 'suite' ? 'suite' : 'test'
      return reply.send(baselineStore.getPair(testUid, scope))
    }
  )
  s.get(
    BASELINE_API.responses,
    async (request: FastifyRequest<{ Params: BaselineGetParams }>, reply) => {
      const attempt = baselineStore.get(request.params.testUid)
      if (!attempt) {
        return reply.code(404).send({ error: 'No preserved run for this uid' })
      }
      const order = replayOrder(attempt)
      const body: BaselineResponsesResponse = {
        testUid: attempt.testUid,
        responses: replayResponses(attempt),
        requests: replayRequests(attempt),
        ...(order ? { order } : {})
      }
      return reply.send(body)
    }
  )
}

/** How long a dashboard that reloads takes to be back. */
const DASHBOARD_RELOAD_MS = 5000

function handleClientWsClose(socket: WebSocket): void {
  clients.delete(socket)
  // Last dashboard window closed — tell the worker so it can wind down. Lets
  // the user close Chrome to end an interactive review session under any
  // runner. Route to the PARENT worker — it owns the keep-alive + shutdown
  // handler. The `workerSocket` ref may point at a rerun child that's about
  // to exit; falling back to `parentWorkerSocket` handles that (and a fresh
  // post-rerun click before the child fully closes).
  const target =
    parentWorkerSocket?.readyState === WebSocket.OPEN
      ? parentWorkerSocket
      : workerSocket?.readyState === WebSocket.OPEN
        ? workerSocket
        : undefined
  if (clients.size === 0 && target) {
    target.send(
      JSON.stringify({ scope: WS_SCOPE.clientDisconnected, data: {} })
    )
  }
  if (clients.size === 0 && testRunner.rerunning) {
    // Or it would go on opening browsers for suites nobody waits for.
    setTimeout(() => {
      if (clients.size === 0 && testRunner.rerunning) {
        stopRun()
      }
    }, DASHBOARD_RELOAD_MS).unref()
  }
}

function registerClientWebSocket(s: FastifyInstance): void {
  s.get(
    WS_PATHS.client,
    { websocket: true },
    (socket: WebSocket, _req: FastifyRequest) => {
      log.info(
        `client connected (replaying ${messageBuffer.length} buffered message(s))`
      )
      replayBufferedMessages(socket)
      if (runPlan) {
        socket.send(runPlan)
      }
      clients.add(socket)
      idleExit.trackDashboard(socket)
      socket.on('close', () => handleClientWsClose(socket))
      // Each parallel worker holds its first test until the dashboard is there.
      for (const worker of workers) {
        worker.send(
          JSON.stringify({ scope: WS_SCOPE.clientConnected, data: {} })
        )
      }
    }
  )
}

/** The rerun a worker belongs to. One that does not say counts as the latest's, so none of its reports are taken for old ones. */
function rerunOf(sent: string | undefined): {
  rerun: number
  isRerunChild: boolean
} {
  const said = Number(sent)
  if (sent !== undefined && !said) {
    return { rerun: 0, isRerunChild: false }
  }
  const isRerunChild = testRunner.consumeRerunChildFlag()
  return said
    ? { rerun: said, isRerunChild: true }
    : { rerun: baselineStore.owners.latest, isRerunChild }
}

function registerWorkerWebSocket(s: FastifyInstance): void {
  s.get(
    WS_PATHS.worker,
    { websocket: true },
    (socket: WebSocket, req: FastifyRequest) => {
      // Don't drop the message buffer for rerun-child connects (the dashboard
      // tree dedupes by uid and stale state must survive). Same applies to
      // baselineStore.activeRun — keep it across reruns so Preserve & Rerun on
      // a different failed test still finds data; #updateNode handles window
      // expansion across reruns of the same test.
      const query = req.query as Partial<
        Record<keyof typeof WORKER_WS_QUERY, string>
      >
      const { rerun, isRerunChild } = rerunOf(query.rerun)
      // A mid-run session-change reconnect (e.g. after `browser.end()`) reopens
      // this socket; keep the accumulated run state so earlier tests' commands
      // survive for Preserve & Rerun instead of being wiped.
      const isReconnect = query?.[WORKER_WS_QUERY.reconnect] === '1'
      // A run opens one worker socket per spec file, so the second spec's
      // worker is a fresh connect with neither flag set. Its run id matches,
      // which is what keeps earlier specs preservable.
      const runId = query?.[WORKER_WS_QUERY.runId]
      const isSameRun = Boolean(runId) && runId === activeRunId
      if (!isRerunChild && !isReconnect && !isSameRun) {
        messageBuffer.length = 0
        saveWatcher?.stop()
        testedSites.clear()
        baselineStore.resetActiveRun()
        baselineStore.untrackRerun()
        // A rerun child's id is left unrecorded, which keeps the parent run's
        // identity, so its later workers still read as same-run.
        activeRunId = runId
        testRunner.runId = runId
      }
      workerSocket = socket
      workers.add(socket)
      // A parallel run's first process outlives its workers and waits for the window to close.
      if (
        !isRerunChild &&
        !(isSameRun && parentWorkerSocket?.readyState === WebSocket.OPEN)
      ) {
        parentWorkerSocket = socket
      }
      idleExit.trackWorker(socket)
      let planned = false
      socket.on('close', () => {
        workers.delete(socket)
        // Its process may have ended without saying so.
        if (planned) {
          announceRunPlan({})
        }
        if (workerSocket === socket) {
          workerSocket = undefined
        }
        if (parentWorkerSocket === socket) {
          parentWorkerSocket = undefined
        }
      })
      if (clients.size > 0) {
        socket.send(
          JSON.stringify({ scope: WS_SCOPE.clientConnected, data: {} })
        )
      }
      socket.on(
        'message',
        createWorkerMessageHandler({
          worker: ++workerConnections,
          own: (scope, data) => baselineStore.owners.own(scope, data, rerun),
          isLatest: () => rerun >= baselineStore.owners.latest,
          baselineStore,
          testRunner,
          videoRegistry,
          broadcastToClients,
          clientCount: () => clients.size,
          onSources: watchSources,
          onPlan: (plan) => {
            planned = Boolean(plan.files)
            announceRunPlan(plan)
          },
          onPages: (entries) => testedSites.note(entries),
          replyToWorker: (message) => {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(message)
            }
          }
        })
      )
    }
  )
}

function registerVideoRoute(s: FastifyInstance): void {
  s.get(
    '/api/video/:sessionId',
    {
      preHandler: s.rateLimit({
        max: 30,
        timeWindow: '1 minute'
      })
    },
    async (
      request: FastifyRequest<{ Params: { sessionId: string } }>,
      reply
    ) => {
      return serveVideo(request.params.sessionId, request, reply)
    }
  )
}

/**
 * Serve the page-side collector so an adapter can inject it without owning a
 * copy. Read once at registration: the bundle cannot change while the process
 * runs, and this keeps a per-navigation fetch off the disk.
 */
function registerCollectorRoute(s: FastifyInstance, source: string): void {
  s.get(COLLECTOR_API.get, async (_request, reply) =>
    reply.type(COLLECTOR_CONTENT_TYPE).send(source)
  )
}

/**
 * Serve the page-side element scripts, generated per runner.
 *
 * The collector route above exists because an adapter cannot be expected to
 * carry its own copy of page code; these are the same thing for the element
 * tree. Generated per request rather than read once like the collector, because
 * the scripts bake in the caller's locator dialect — the runner decides whether
 * a text locator comes out as `a*=Logout` or as XPath.
 */
function registerElementScriptsRoute(s: FastifyInstance): void {
  s.get(
    ELEMENT_SCRIPTS_API.get,
    async (
      request: FastifyRequest<{ Querystring: { runner?: string } }>,
      reply
    ) => {
      const raw = request.query?.runner
      // Narrowed, never trusted: an unknown value would otherwise reach
      // locatorDialect and silently pick a dialect for a runner that is not one.
      const runner = isTestRunnerId(raw) ? raw : undefined
      return reply
        .type(ELEMENT_SCRIPTS_CONTENT_TYPE)
        .send(JSON.stringify(buildElementScripts(runner)))
    }
  )
}

/** Serve the readiness probe, injection, drain and performance read the JS
 *  adapters import from shared. Built once: unlike the element scripts, none
 *  of them depends on the caller. */
function registerPageScriptsRoute(s: FastifyInstance): void {
  const body = JSON.stringify(buildPageScripts())
  s.get(PAGE_SCRIPTS_API.get, async (_request, reply) =>
    reply.type(PAGE_SCRIPTS_CONTENT_TYPE).send(body)
  )
}

/** Lets the launcher run dashboard reruns in a browser session it keeps open; reruns it declines are spawned. */
export function setWarmRerunHandler(handler: WarmRerunHandler | undefined) {
  testRunner.setWarmRerunHandler(handler)
}

export type { IdleExitOptions }

type StartedBackend = { server: FastifyInstance; port: number }

export async function start(
  opts: DevtoolsBackendOptions = {}
): Promise<StartedBackend> {
  try {
    return await listenOnFreePort(opts)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
      throw error
    }
    // Another run took the port after it was found free. `getPort` never repeats one to the same process.
    await server?.close()
    return listenOnFreePort(opts)
  }
}

async function listenOnFreePort(
  opts: DevtoolsBackendOptions
): Promise<StartedBackend> {
  const host = opts.hostname || 'localhost'
  // `??`, not `||`: port 0 asks for any free port, as `listen(0)` does.
  const preferredPort = opts.port ?? DEFAULT_PORT
  const port = await getPort({ port: preferredPort })
  if (opts.port && port !== opts.port) {
    log.warn(`Port ${opts.port} is already in use, using port ${port} instead`)
  }

  idleExit = new IdleExit(opts.idleExit)
  const appPath = await getDevtoolsApp()
  // Resolved before the server binds: a backend that cannot serve the collector
  // should fail at startup, not when an adapter first asks for it mid-run.
  const collectorSource = await getCollectorSource()
  // At `info` it prints a JSON line per address and per file loaded, which buries the test output.
  server = Fastify({ logger: { level: 'warn' } })
  await server.register(rateLimit, { max: 100, timeWindow: '1 minute' })
  await server.register(websocket)
  await server.register(staticServer, { root: appPath })
  // The dashboard and show-trace replay recorded pages too, so they get the hosted player's policy.
  server.addHook('onSend', async (request, reply, payload) => {
    if (String(reply.getHeader('content-type') ?? '').startsWith('text/html')) {
      reply.header(
        'Content-Security-Policy',
        playerCsp(dashboardSocketSource(request.headers.host))
      )
    }
    return payload
  })

  // Run starts a process from its body, and a baseline holds the run's data: only this machine may call them.
  const local = [...Object.values(TESTS_API), ...Object.values(BASELINE_API)]
  server.addHook('onRequest', onlyLocalCallers(host, local))
  registerTraceRoutes(server, opts)
  registerCollectorRoute(server, collectorSource)
  registerElementScriptsRoute(server)
  registerPageScriptsRoute(server)
  registerPageResourceRoute(server, host, testedSites)
  registerTestRoutes(server, host, port)
  registerBaselineRoutes(server)
  const workerConnected = () =>
    [...workers].some((socket) => socket.readyState === WebSocket.OPEN)
  // The live routes act on the run for an AI, so they exist only when the run turned MCP on.
  const announce =
    opts.mcp &&
    enableDashboardMcp(server, baselineStore, { host, port, workerConnected })
  registerClientWebSocket(server)
  registerWorkerWebSocket(server)
  registerVideoRoute(server)

  log.info(`Starting WebdriverIO Devtools application on port ${port}`)
  await server.listen({ port, host })
  if (announce) {
    forgetDashboard = announce()
  }
  return { server, port }
}

/** Whether anyone is looking at the dashboard now. */
export const dashboardIsOpen = (): boolean => clients.size > 0

export async function stop() {
  if (!server) {
    return
  }

  log.info('Shutting down WebdriverIO Devtools application')
  idleExit.disarm()
  forgetDashboard?.()
  saveWatcher?.stop()
  saveWatcher = undefined
  runPlan = undefined
  // The request of a run that waits is still open too, and the server waits for that.
  testRunner.stop()

  // Close all WebSocket connections first
  clients.forEach((client) => {
    if (
      client.readyState === WebSocket.OPEN ||
      client.readyState === WebSocket.CONNECTING
    ) {
      client.terminate()
    }
  })
  clients.clear()

  await server.close()
}
