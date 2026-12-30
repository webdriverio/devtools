import logger from '@wdio/logger'
import {
  noteWorker,
  WS_SCOPE,
  type PreservedAttempt,
  type RunPlanWsPayload,
  type TraceScope
} from '@wdio/devtools-shared'
import type { baselineStore as BaselineStore } from './baselineStore.js'
import type { testRunner as TestRunner } from './runner.js'
import { tryHandleTraceExportMessage } from './trace-export-message.js'
import { baselineSavedMessage } from './baseline/saved-message.js'
import { testFilesOf } from './baseline/saved-names.js'

/** Scopes the backend keeps for the trace writer and never forwards to dashboard clients. */
const ARCHIVE_ONLY_SCOPES: ReadonlySet<string> = new Set<TraceScope>([
  'pageResources',
  'resourceReReads'
])

const log = logger('@wdio/devtools-backend')

export interface WorkerMessageContext {
  baselineStore: typeof BaselineStore
  testRunner: typeof TestRunner
  videoRegistry: Map<string, string>
  broadcastToClients: (message: string) => void
  clientCount: () => number
  /** The connection's number, which tells parallel workers' rows apart. */
  worker?: number
  /** What this worker may still report of a message, once a rerun took some of its tests over; undefined for none of it. */
  own?: (scope: string | undefined, data: unknown) => unknown
  /** Whether this worker is of the last rerun, whose reports alone say that one ran a test. */
  isLatest?: () => boolean
  /** Told the paths of source files and of the files its tests are in, as the run records them. */
  onSources?: (files: string[]) => void
  /** Told how many tests the run will have, and that it is over. */
  onPlan?: (plan: RunPlanWsPayload) => void
  /** Told what the run records of its pages, each entry with the page's `url` when it names one. */
  onPages?: (entries: { url?: unknown }[]) => void
  /** Back down the worker's own socket. Absent when the socket has already
   *  gone, which is ordinary at the end of a run. */
  replyToWorker?: (message: string) => void
}

/** The message as the dashboard gets it. The number goes in front of the text, so a large message is not written out again. */
function withWorker(message: string, worker: number | undefined): string {
  return worker === undefined || !message.startsWith('{"')
    ? message
    : `{"worker":${worker},${message.slice(1)}`
}

// Returns true if the message was fully handled and shouldn't be forwarded.
function tryHandleControlMessage(
  parsed: { scope?: string; data?: Record<string, unknown> },
  ctx: WorkerMessageContext
): boolean {
  if (parsed.scope === WS_SCOPE.clearCommands) {
    const testUid = parsed.data?.testUid
    log.info(`Clearing commands for test: ${testUid || 'all'}`)
    // Clearing without a uid is a full reset; wipe the baseline accumulator.
    if (!testUid) {
      ctx.baselineStore.resetActiveRun()
    }
    ctx.broadcastToClients(
      JSON.stringify({
        scope: WS_SCOPE.clearExecutionData,
        data: { uid: testUid }
      })
    )
    return true
  }
  if (parsed.scope === 'config' && parsed.data?.configFile) {
    const configFile = String(parsed.data.configFile)
    ctx.testRunner.registerConfigFile(configFile)
    log.info(`Registered config file for reruns: ${configFile}`)
    return true
  }
  if (parsed.scope === WS_SCOPE.runPlan) {
    ctx.onPlan?.((parsed.data ?? {}) as RunPlanWsPayload)
    return true
  }
  // Screencast: store the absolute videoPath in the registry (backend-only),
  // then forward the sessionId plus recording timing (startTime/duration) so
  // the UI can fetch via /api/video/:sessionId and map actions onto the video.
  if (parsed.scope === 'screencast' && parsed.data?.sessionId) {
    const sessionId = String(parsed.data.sessionId)
    const videoPath =
      typeof parsed.data.videoPath === 'string'
        ? parsed.data.videoPath
        : undefined
    if (videoPath) {
      ctx.videoRegistry.set(sessionId, videoPath)
      log.info(`Screencast registered for session ${sessionId}: ${videoPath}`)
    }
    const startTime =
      typeof parsed.data.startTime === 'number'
        ? parsed.data.startTime
        : undefined
    const duration =
      typeof parsed.data.duration === 'number'
        ? parsed.data.duration
        : undefined
    ctx.broadcastToClients(
      JSON.stringify({
        scope: 'screencast',
        data: { sessionId, startTime, duration }
      })
    )
    return true
  }
  return false
}

/**
 * Build the worker WS `message` listener for {@link WS_PATHS.worker}. Handles
 * the control scopes inline (`clearCommands`, `config`, `runPlan`, `screencast`) and
 * forwards everything else verbatim to the dashboard clients.
 */
export function createWorkerMessageHandler(
  ctx: WorkerMessageContext
): (message: Buffer) => void {
  return (message: Buffer) => {
    // Use `debug` — at `info` this feeds the worker's stream capture loop.
    const count = ctx.clientCount()
    log.debug(
      `received ${message.length} byte message from worker to ${count} client${count > 1 ? 's' : ''}`
    )
    let rerunEnded: PreservedAttempt | undefined
    let text = message.toString()
    try {
      const parsed = JSON.parse(text)
      const own = ctx.own ? ctx.own(parsed.scope, parsed.data) : parsed.data
      if (own !== parsed.data) {
        if (own === undefined) {
          return
        }
        parsed.data = own
        text = JSON.stringify(parsed)
      }
      if (tryHandleControlMessage(parsed, ctx)) {
        return
      }
      if (
        tryHandleTraceExportMessage(parsed, {
          activeRun: () => ctx.baselineStore.activeRun(),
          replyToWorker: ctx.replyToWorker
        })
      ) {
        return
      }
      // Tee the event into the baseline accumulator for time-window
      // partitioning at preserve time. After special-case handling so we
      // don't accumulate control frames (clearCommands, screencast).
      noteWorker(parsed.data, ctx.worker)
      rerunEnded = ctx.baselineStore.recordEvent(
        parsed.scope,
        parsed.data,
        ctx.worker
      )
      if (parsed.scope === 'suites') {
        if (ctx.isLatest?.() ?? true) {
          ctx.testRunner.noteReport()
        }
        ctx.onSources?.(testFilesOf(ctx.baselineStore.activeRun().nodes))
      }
      if (parsed.scope === 'sources') {
        ctx.onSources?.(Object.keys(parsed.data ?? {}))
      }
      if (parsed.scope === 'metadata' || parsed.scope === 'mutations') {
        ctx.onPages?.([parsed.data].flat().filter(Boolean))
      }
      // Bodies only the trace writer reads: a dashboard client has no use for them, and the replay buffer would hold them for the run.
      if (ARCHIVE_ONLY_SCOPES.has(parsed.scope)) {
        return
      }
    } catch {
      // Not JSON or parsing failed — forward as-is.
    }
    ctx.broadcastToClients(withWorker(text, ctx.worker))
    // After the frame that ended the rerun, so a dashboard has the test's state when Compare reads the outcome.
    if (rerunEnded) {
      ctx.broadcastToClients(baselineSavedMessage(rerunEnded))
    }
  }
}
