/**
 * What each dashboard tool does, in the backend's own process: the run it
 * holds is turned into a trace on request and read with the trace queries, and
 * reruns go through the same calls the dashboard's buttons make.
 */

import { randomUUID } from 'node:crypto'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { FastifyInstance } from 'fastify'
import type { LiveRerunRequest } from '@wdio/devtools-shared'
import {
  MIN_QUERY_CHARS,
  asTraceData,
  bytesZipSource,
  errorText,
  openTraceSource,
  pageOf,
  traceActionWithCauses,
  traceActions,
  traceCompare,
  traceConsole,
  traceErrors,
  traceNetwork,
  traceNetworkRequest,
  traceScreenshot,
  traceSnapshot,
  traceSource,
  traceSummary,
  traceTestSelector,
  traceTimeline,
  TRACE_ERROR_KIND,
  type TraceHandle
} from '@wdio/devtools-trace-query'

import {
  liveRerun,
  liveStop,
  liveTraceBytes,
  type LiveRouteDeps
} from '../live-actions.js'
import { liveRunStatus } from '../live-run.js'
import { DEFAULT_TOOL_MAX_CHARS } from './tools.js'

export interface DashboardToolDeps extends LiveRouteDeps {
  server: FastifyInstance
  workerConnected: () => boolean
}

type Args = Record<string, unknown> & { maxChars?: number }
export type ToolHandler = (args: Args) => Promise<CallToolResult>

/** Traces kept open at once; opening another closes the one opened longest ago. */
const MAX_OPEN_TRACES = 8
const open = new Map<string, TraceHandle>()

// Random, so an id from another dashboard is refused rather than read as one of this dashboard's traces.
function keep(handle: TraceHandle): string {
  const id = `t-${randomUUID().slice(0, 8)}`
  open.set(id, handle)
  if (open.size > MAX_OPEN_TRACES) {
    open.delete(open.keys().next().value!)
  }
  return id
}

function traceOf(args: Args): TraceHandle {
  const handle = open.get(String(args.trace))
  if (!handle) {
    throw new Error(
      `No open trace "${String(args.trace)}": open one with live_open (the ${MAX_OPEN_TRACES} latest stay open)`
    )
  }
  return handle
}

const text = (value: string): CallToolResult => ({
  content: [{ type: 'text', text: value }]
})
const data = (value: unknown): CallToolResult => text(asTraceData(value))
const budget = (args: Args) => args.maxChars ?? DEFAULT_TOOL_MAX_CHARS

async function openRun(
  deps: DashboardToolDeps,
  uid: string | undefined,
  baseline: boolean
): Promise<TraceHandle> {
  const outcome = await liveTraceBytes({ uid, baseline }, deps)
  if (outcome.code !== 200) {
    throw new Error((outcome.body as { error: string }).error)
  }
  const bytes = new Uint8Array(outcome.body as Buffer)
  return openTraceSource(bytesZipSource(bytes))
}

// The extra fields beside a page of tests are paid for out of its budget.
const STATUS_FIELDS_CHARS = 300

function status(deps: DashboardToolDeps, args: Args): CallToolResult {
  const run = liveRunStatus(
    deps.activeRun(),
    (uid) => deps.get(uid) !== undefined,
    deps.workerConnected()
  )
  const shown = errorText(deps.activeRun())
  const tests = run.tests
    .filter((test) => !args.state || test.state === args.state)
    .map((test) => (test.error ? { ...test, error: shown(test.error) } : test))
  return data({
    workerConnected: run.workerConnected,
    counts: run.counts,
    ...pageOf(
      tests,
      {
        cursor: args.cursor as string | undefined,
        maxChars: budget(args) - STATUS_FIELDS_CHARS
      },
      { scope: `live-status:${String(args.state ?? '')}` }
    )
  })
}

async function screenshot(args: Args): Promise<CallToolResult> {
  const shot = await traceScreenshot(traceOf(args), String(args.callId))
  if (!shot) {
    return text('The trace holds no image at or before this action.')
  }
  if ('unavailable' in shot) {
    return data(shot)
  }
  const { bytes, ...about } = shot
  return {
    content: [
      { type: 'text', text: asTraceData(about) },
      {
        type: 'image',
        data: Buffer.from(bytes).toString('base64'),
        mimeType: shot.mimeType
      }
    ]
  }
}

function queries(): Record<string, ToolHandler> {
  const page = (args: Args) => ({
    ...args,
    trace: undefined,
    maxChars: budget(args)
  })
  return {
    trace_errors: async (args) => data(traceErrors(traceOf(args), page(args))),
    trace_actions: async (args) =>
      data(traceActions(traceOf(args), page(args))),
    trace_action: async (args) =>
      data(
        await traceActionWithCauses(
          traceOf(args),
          String(args.callId),
          page(args)
        )
      ),
    trace_console: async (args) =>
      data(traceConsole(traceOf(args), page(args))),
    trace_network: async (args) =>
      data(traceNetwork(traceOf(args), page(args))),
    trace_network_request: async (args) =>
      data(
        await traceNetworkRequest(traceOf(args), String(args.id), page(args))
      ),
    trace_snapshot: async (args) => {
      const snapshot = traceSnapshot(
        traceOf(args),
        String(args.callId),
        page(args)
      )
      return snapshot
        ? data(snapshot)
        : text('Nothing was captured of the page at or before this action.')
    },
    trace_test_selector: async (args) =>
      data(
        traceTestSelector(
          traceOf(args),
          String(args.callId),
          String(args.selector),
          page(args)
        )
      ),
    trace_screenshot: screenshot,
    trace_timeline: async (args) =>
      data(traceTimeline(traceOf(args), page(args))),
    trace_source: async (args) =>
      data(
        traceSource(traceOf(args), {
          callId: args.callId as string | undefined,
          file: args.file as string | undefined,
          line: args.line as number | undefined,
          contextLines: args.contextLines as number | undefined,
          maxChars: budget(args)
        })
      )
  }
}

function liveTools(deps: DashboardToolDeps): Record<string, ToolHandler> {
  return {
    live_status: async (args) => status(deps, args),
    live_open: async (args) => {
      const handle = await openRun(
        deps,
        args.uid as string | undefined,
        args.baseline === true
      )
      // Half each, so the failure a summary names comes with it: reading it is the next call otherwise, as it is when half is too little.
      const half = Math.floor(Number(budget(args)) / 2)
      const both = half >= MIN_QUERY_CHARS
      const maxChars = both ? half : budget(args)
      const summary = traceSummary(handle, { maxChars })
      const { kind, callId } = summary.firstError ?? {}
      return data({
        trace: keep(handle),
        summary,
        ...(both && kind === TRACE_ERROR_KIND.ACTION && callId
          ? {
              failure: await traceActionWithCauses(handle, callId, { maxChars })
            }
          : {})
      })
    },
    live_compare: async (args) => {
      const uid = String(args.uid)
      const [preserved, latest] = await Promise.all([
        openRun(deps, uid, true),
        openRun(deps, uid, false)
      ])
      return data(traceCompare(preserved, latest, { maxChars: budget(args) }))
    },
    live_rerun: async (args) => {
      const outcome = await liveRerun(
        deps.server,
        args as Partial<LiveRerunRequest>,
        deps
      )
      if (outcome.code !== 200) {
        throw new Error((outcome.body as { error: string }).error)
      }
      return text(
        `Rerun of ${String(args.testUid)} started${args.preserve ? ', compared with its preserved run (live_compare)' : ''}. Follow it with live_status.`
      )
    },
    live_stop: async () => {
      await liveStop(deps.server)
      return text('Stopped the rerun, if one was running.')
    }
  }
}

/** Every tool's handler, by tool name. */
export function dashboardToolHandlers(
  deps: DashboardToolDeps
): Record<string, ToolHandler> {
  return { ...queries(), ...liveTools(deps) }
}
