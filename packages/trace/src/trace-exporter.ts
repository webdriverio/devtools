// Converts a captured TraceLog into a trace.zip Buffer.
// Stays runner-agnostic so the three adapters can call this directly.

import fs from 'node:fs/promises'
import path from 'node:path'
import { TRACE_ZIP_ENTRIES } from '@wdio/devtools-shared'
import type {
  ActionSnapshot,
  CommandLog,
  ConsoleLog,
  DeviceInfo,
  Metadata,
  NetworkRequest,
  OrderEvent,
  PageResource,
  ResourceReRead,
  SecretRedactor,
  ScreencastFrame,
  TestMetadataMap,
  TestRunnerId,
  TraceFormat,
  TraceLog,
  TraceMutation
} from '@wdio/devtools-shared'
import {
  deviceFromCapabilities,
  hasScreenshot,
  mapCommandToAction
} from '@wdio/devtools-shared'
import {
  buildConsoleEvents,
  type ConsoleEvent,
  type StdioEvent
} from './trace-console.js'
import {
  buildFilmstripEvents,
  buildSnapshotResources,
  type ScreencastFrameEvent
} from './trace-snapshots.js'
import { buildDenseScreencast } from './screencast-trace.js'
import {
  buildImageFrameSnapshots,
  buildScreenshotResourceSnapshots,
  FrameSnapshotIndex,
  type FrameSnapshotEvent,
  type ScreenshotResourceEvent
} from './trace-frame-snapshots.js'
import { buildActionEvents, type ActionEvent } from './trace-action-events.js'
import { buildSourceResources } from './trace-sources.js'
import {
  buildTraceZip,
  uniqueResources,
  type TraceZipResource
} from './trace-zip-writer.js'
import { buildPageResourceEntries } from './trace-page-resources.js'
import { buildNetworkEntries } from './trace-network.js'
import { buildMutationsNdjson } from './trace-mutations.js'
import { buildOrderNdjson } from './trace-order.js'
import { generateTranscript } from './trace-transcript.js'

// Transcript building moved to its own module; re-exported here because this is
// the name the package barrel and downstream adapters already import.
export { generateTranscript }

const TRACE_VERSION = 8
const LIBRARY_NAME = '@wdio/devtools-core'
const LIBRARY_VERSION = '1.0.0'

interface ContextOptionsEvent {
  version: number
  type: 'context-options'
  origin: 'library'
  libraryName: string
  libraryVersion: string
  browserName: string
  platform: string
  wallTime: number
  monotonicTime: number
  sdkLanguage: string
  title: string
  contextId: string
  options: { viewport: { width: number; height: number } }
  /** Extension field: the runner that recorded this zip, so the player can tell
   *  the user how to resolve a captured locator in their own framework. Absent
   *  when the capture didn't identify itself, and in foreign zips. */
  runner?: TestRunnerId
  /** Extension field: the device this was recorded on. `browserName` is
   *  normalized to `chromium` for a native session and `platform` names the
   *  HOST OS, so without this the device survived only as prose in `title`.
   *  Absent for a desktop capture and in foreign zips. */
  device?: DeviceInfo
}

type TraceEvent =
  | ContextOptionsEvent
  | ActionEvent
  | ScreencastFrameEvent
  | ConsoleEvent
  | StdioEvent
  | FrameSnapshotEvent
  | ScreenshotResourceEvent

function shortId(sessionId?: string): string {
  return (sessionId ?? Math.random().toString(36).slice(2, 10)).slice(0, 8)
}

function allocateTraceIds(sessionId?: string): {
  contextId: string
  pageId: string
} {
  const idPrefix = shortId(sessionId)
  return { contextId: `context@${idPrefix}`, pageId: `page@${idPrefix}` }
}

/**
 * A native session's `browserName` stays normalized to `chromium` because a
 * standard trace viewer keys its own behaviour off that field and knows no
 * mobile platform. That normalization is why the device needs a field of its
 * own: with `device` on the event, the name no longer has to carry the fact.
 */
function resolveContextNaming(caps: Record<string, unknown> | undefined): {
  browserName: string
  title: string
  device?: DeviceInfo
} {
  const device = deviceFromCapabilities(caps)
  if (device) {
    // Title unchanged from before the `device` field existed; it is prose for a
    // foreign viewer, and the typed field is what our own consumers read.
    return {
      browserName: 'chromium',
      title: device.name
        ? `${device.platform} — ${device.name}`
        : device.platform,
      device
    }
  }
  const browserName =
    typeof caps?.browserName === 'string' ? caps.browserName : 'chromium'
  return { browserName, title: browserName }
}

function buildContextOptions(
  trace: TraceLog,
  contextId: string,
  wallTime: number
): ContextOptionsEvent {
  const caps = trace.metadata.capabilities as
    Record<string, unknown> | undefined
  const { browserName, title, device } = resolveContextNaming(caps)
  const viewport = trace.metadata.viewport ?? { width: 1280, height: 720 }
  return {
    version: TRACE_VERSION,
    type: 'context-options',
    origin: 'library',
    libraryName: LIBRARY_NAME,
    libraryVersion: LIBRARY_VERSION,
    browserName,
    platform:
      process.platform === 'darwin'
        ? 'darwin'
        : process.platform === 'win32'
          ? 'windows'
          : 'linux',
    wallTime,
    monotonicTime: 0,
    sdkLanguage: 'javascript',
    title,
    contextId,
    options: {
      viewport: { width: viewport.width, height: viewport.height }
    },
    ...(trace.metadata.runner ? { runner: trace.metadata.runner } : {}),
    // A capture states its own device; the metadata's is preferred over one
    // re-derived here, because an adapter may know the device from a source
    // its capabilities never carried.
    ...((trace.metadata.device ?? device)
      ? { device: trace.metadata.device ?? device }
      : {})
  }
}

/**
 * Build a trace.zip buffer from the captured TraceLog.
 * Filters commands through ACTION_MAP and renames to trace vocabulary;
 * network entries become HAR resource-snapshots; per-action screenshots,
 * element JSON, and snapshot text are written under `resources/`.
 */
/** Chronological sort key — see `compareEvents` for the tie-breaker rationale. */
function eventTime(e: TraceEvent): number {
  switch (e.type) {
    case 'context-options':
      return -Infinity
    case 'resource-snapshot':
      return e.snapshot._monotonicTime
    case 'before':
      return e.startTime
    case 'after':
      return e.endTime
    case 'screencast-frame':
      return e.timestamp
    case 'frame-snapshot':
      return e.snapshot.timestamp
    case 'console':
      return e.time
    case 'stdout':
    case 'stderr':
      return e.timestamp
  }
}

/** At the same timestamp T: an action's `after` ends first, then the
 *  snapshot captured at the action boundary, then console output observed
 *  at the boundary, then the next action's `before`. Matches the viewer's
 *  expectation that the screencast frame shows the state between the
 *  previous action's completion and the next one's start. */
function eventOrder(e: TraceEvent): number {
  switch (e.type) {
    case 'context-options':
    case 'resource-snapshot':
      return 0
    case 'after':
      return 1
    case 'screencast-frame':
    case 'frame-snapshot':
      return 2
    case 'console':
    case 'stdout':
    case 'stderr':
      return 3
    case 'before':
      return 4
  }
}

function compareEvents(a: TraceEvent, b: TraceEvent): number {
  const dt = eventTime(a) - eventTime(b)
  return dt !== 0 ? dt : eventOrder(a) - eventOrder(b)
}

interface TraceBundle {
  traceNdjson: string
  networkNdjson: Buffer
  transcriptMd: string
  mutationsNdjson: Buffer
  pageResourcesNdjson: Buffer
  orderNdjson: Buffer
  resources: TraceZipResource[]
}

function buildEventStream(
  trace: TraceLog,
  ctxOptions: ContextOptionsEvent,
  pageId: string,
  wallTime: number,
  testMetadata?: TestMetadataMap,
  denseFrameEvents: ScreencastFrameEvent[] = []
): TraceEvent[] {
  const viewport = trace.metadata.viewport ?? { width: 1280, height: 720 }
  const snapshots = trace.actionSnapshots ?? []
  const snapshotIndex = new FrameSnapshotIndex(snapshots)
  // Dense frames supersede the sparse per-action filmstrip; per-action DOM is
  // carried by the frame-snapshot events, so sparse frames would only duplicate.
  const filmstrip =
    denseFrameEvents.length > 0
      ? denseFrameEvents
      : buildFilmstripEvents(snapshots, pageId, wallTime, viewport)
  const events: TraceEvent[] = [
    ctxOptions,
    ...filmstrip,
    ...buildActionEvents(
      trace.commands,
      pageId,
      wallTime,
      testMetadata,
      snapshotIndex
    ),
    ...buildImageFrameSnapshots(
      snapshotIndex.refs(),
      pageId,
      wallTime,
      viewport
    ),
    ...buildScreenshotResourceSnapshots(snapshotIndex.refs(), pageId),
    ...buildConsoleEvents(trace.consoleLogs, pageId, wallTime)
  ]
  events.sort(compareEvents)
  return events
}

/** What the exporters take beside the TraceLog itself. */
interface ExportOptions {
  sessionId?: string
  wallTimeOverride?: number
  testMetadata?: TestMetadataMap
}

function buildTraceBundle(
  trace: TraceLog,
  opts: ExportOptions = {}
): TraceBundle {
  // wallTime anchors monotonic offsets at the first captured command so
  // subsequent actions render at positive deltas in the trace viewer.
  const firstCommandTs = trace.commands[0]?.timestamp
  const wallTime = opts.wallTimeOverride ?? firstCommandTs ?? Date.now()
  const { contextId, pageId } = allocateTraceIds(opts.sessionId)
  const ctxOptions = buildContextOptions(trace, contextId, wallTime)
  const dense = buildDenseScreencast(
    trace.screencastFrames ?? [],
    pageId,
    wallTime,
    trace.metadata.viewport ?? { width: 1280, height: 720 }
  )
  const events = buildEventStream(
    trace,
    ctxOptions,
    pageId,
    wallTime,
    opts.testMetadata,
    dense.events
  )
  const network = buildNetworkEntries(trace, wallTime, pageId)
  const pageResources = buildPageResourceEntries(
    trace.pageResources,
    trace.mutations ?? []
  )
  return {
    traceNdjson: events.map((e) => JSON.stringify(e)).join('\n') + '\n',
    networkNdjson: network.ndjson,
    transcriptMd: generateTranscript(
      trace.commands,
      wallTime,
      ctxOptions.title
    ),
    mutationsNdjson: buildMutationsNdjson(trace.mutations ?? []).ndjson,
    pageResourcesNdjson: pageResources.indexNdjson,
    orderNdjson: buildOrderNdjson(trace.orderEvents),
    resources: [
      ...buildSnapshotResources(trace.actionSnapshots ?? [], pageId),
      ...dense.resources,
      ...buildSourceResources(trace.sources),
      ...network.resources,
      ...pageResources.resources
    ]
  }
}

export async function exportTraceZip(
  trace: TraceLog,
  opts: ExportOptions = {}
): Promise<Buffer> {
  const bundle = buildTraceBundle(trace, opts)
  return buildTraceZip({
    traceNdjson: bundle.traceNdjson,
    networkNdjson: bundle.networkNdjson,
    resources: bundle.resources,
    transcriptMd: bundle.transcriptMd,
    mutationsNdjson: bundle.mutationsNdjson,
    pageResourcesNdjson: bundle.pageResourcesNdjson,
    orderNdjson: bundle.orderNdjson
  })
}

async function exportTraceDirectory(
  trace: TraceLog,
  targetDir: string,
  opts: ExportOptions = {}
): Promise<void> {
  const bundle = buildTraceBundle(trace, opts)
  const entry = (name: string) => path.join(targetDir, name)
  const {
    trace: T,
    network,
    mutations,
    transcript,
    pageResources,
    order,
    resourcesDir
  } = TRACE_ZIP_ENTRIES
  await fs.mkdir(entry(resourcesDir), { recursive: true })
  await Promise.all([
    fs.writeFile(entry(T), bundle.traceNdjson),
    fs.writeFile(entry(transcript), bundle.transcriptMd, 'utf8'),
    bundle.networkNdjson.length
      ? fs.writeFile(entry(network), bundle.networkNdjson)
      : Promise.resolve(),
    bundle.mutationsNdjson.length
      ? fs.writeFile(entry(mutations), bundle.mutationsNdjson)
      : Promise.resolve(),
    bundle.pageResourcesNdjson.length
      ? fs.writeFile(entry(pageResources), bundle.pageResourcesNdjson)
      : Promise.resolve(),
    bundle.orderNdjson.length
      ? fs.writeFile(entry(order), bundle.orderNdjson)
      : Promise.resolve(),
    ...uniqueResources(bundle.resources).map((r) =>
      fs.writeFile(
        path.join(targetDir, TRACE_ZIP_ENTRIES.resourcesDir, r.resourceName),
        r.data
      )
    )
  ])
}

/** Minimum capturer surface needed to assemble a TraceLog. */
export interface TraceCapturer {
  mutations: TraceMutation[]
  traceLogs: string[]
  consoleLogs: ConsoleLog[]
  networkRequests: NetworkRequest[]
  commandsLog: CommandLog[]
  sources: Map<string, string>
  metadata?: Metadata
  startWallTime?: number
  /** The whole run's stored stylesheets and fonts; the writer keeps what this trace's DOM uses. */
  pageResources?: readonly PageResource[]
  resourceReReads?: readonly ResourceReRead[]
  /** With `recordOrder`: the events each page saw, in the order it saw them. */
  orderEvents?: readonly OrderEvent[]
}

export interface WriteTraceZipOptions {
  outputDir: string
  sessionId: string
  capabilities?: unknown
  /**
   * Per-action snapshots from a Phase-3-style hook. When omitted, snapshots
   * are synthesized from CommandLog entries that carry a screenshot so the
   * viewer still renders thumbnails for adapters without an action hook.
   */
  actionSnapshots?: ActionSnapshot[]
  /** Dense screencast frames for the filmstrip. Thinned + content-addressed at
   *  export time; adapters pass the slice's windowed frames (or all, session
   *  scope). Omitted → no dense filmstrip (byte-stable with today's output). */
  screencastFrames?: readonly ScreencastFrame[]
  /** Output layout — `zip` (default) writes a single archive, `directory`
   *  unpacks the same files into `trace-<id>/`. */
  format?: TraceFormat
  /** Test metadata keyed by testUid for Tracing.tracingGroup events. */
  testMetadata?: TestMetadataMap
  /** Base name for the artifact (zip file stem / directory name). Defaults to
   *  `trace-<sessionId>`; per-test slices pass `'trace'` inside a named folder. */
  fileStem?: string
  /** The run's secrets, replaced in everything the archive holds before it is built. */
  redactor?: SecretRedactor
}

/**
 * Build a TraceLog from a SessionCapturer-shaped source and write the trace
 * artifact (zip file or directory). Returns the absolute path written.
 */
export async function writeTraceZip(
  capturer: TraceCapturer,
  opts: WriteTraceZipOptions
): Promise<string> {
  const traceLog = traceLogFrom(capturer, opts)
  await fs.mkdir(opts.outputDir, { recursive: true })
  const exportOpts = exportOptionsOf(capturer, opts)
  const stem = opts.fileStem ?? `trace-${opts.sessionId}`
  if (opts.format === 'ndjson-directory') {
    const dir = path.join(opts.outputDir, stem)
    await fs.mkdir(dir, { recursive: true })
    await exportTraceDirectory(traceLog, dir, exportOpts)
    return dir
  }
  const zip = await exportTraceZip(traceLog, exportOpts)
  const zipPath = path.join(opts.outputDir, `${stem}.zip`)
  await fs.writeFile(zipPath, zip)
  return zipPath
}

/** What `traceZipBytes` takes: `writeTraceZip`'s options without the ones that place the artifact on disk. */
export type TraceZipBytesOptions = Omit<
  WriteTraceZipOptions,
  'outputDir' | 'format' | 'fileStem'
>

/** The zip `writeTraceZip` writes, as bytes, for a caller that serves it instead of storing it. */
export function traceZipBytes(
  capturer: TraceCapturer,
  opts: TraceZipBytesOptions
): Promise<Buffer> {
  return exportTraceZip(
    traceLogFrom(capturer, opts),
    exportOptionsOf(capturer, opts)
  )
}

function exportOptionsOf(
  capturer: TraceCapturer,
  opts: TraceZipBytesOptions
): ExportOptions {
  return {
    sessionId: opts.sessionId,
    wallTimeOverride: capturer.startWallTime,
    testMetadata: opts.redactor?.redact(opts.testMetadata) ?? opts.testMetadata
  }
}

/** The TraceLog a capturer-shaped source describes, with the run's secrets replaced before anything is built from it. */
function traceLogFrom(
  capturer: TraceCapturer,
  opts: TraceZipBytesOptions
): TraceLog {
  const baseMetadata = capturer.metadata ?? ({} as Metadata)
  const actionSnapshots =
    opts.actionSnapshots ??
    synthesizeSnapshotsFromCommands(capturer.commandsLog)
  const traceLog: TraceLog = {
    mutations: capturer.mutations,
    logs: capturer.traceLogs,
    consoleLogs: capturer.consoleLogs,
    networkRequests: capturer.networkRequests,
    metadata: {
      ...baseMetadata,
      ...(opts.capabilities
        ? { capabilities: opts.capabilities as Metadata['capabilities'] }
        : {})
    },
    commands: capturer.commandsLog,
    sources: Object.fromEntries(capturer.sources),
    ...(actionSnapshots.length ? { actionSnapshots } : {}),
    ...(opts.screencastFrames?.length
      ? { screencastFrames: [...opts.screencastFrames] }
      : {}),
    ...(capturer.pageResources?.length
      ? { pageResources: [...capturer.pageResources] }
      : {}),
    ...(capturer.resourceReReads?.length
      ? { resourceReReads: [...capturer.resourceReReads] }
      : {}),
    ...(capturer.orderEvents?.length
      ? { orderEvents: [...capturer.orderEvents] }
      : {})
  }
  return opts.redactor?.redact(traceLog) ?? traceLog
}

function synthesizeSnapshotsFromCommands(
  commands: CommandLog[]
): ActionSnapshot[] {
  return commands
    .filter((c) => hasScreenshot(c.screenshot) && mapCommandToAction(c.command))
    .map((c) => ({
      timestamp: c.timestamp,
      command: c.command,
      screenshot: c.screenshot
    }))
}
