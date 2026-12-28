// Reads a standard-format trace.zip back into a player payload. Accepts our
// own exporter's output (trace-exporter.ts) and foreign zips: every
// entry ending in `.trace` is an action-event stream (foreign tools write
// `test.trace` plus per-context `0-trace.trace`, ...), every `.network` entry
// is a HAR stream, and `.stacks` sidecars carry call stacks. Commands come
// from before/after events, the filmstrip from screencast-frame events, console
// logs from console/stdio events and page errors, sources from stack frames,
// and DOM mutations from the `.mutations` stream when present. Writers lay a
// zip out differently (frames under `resources/` by hash or by path, sources
// as `resources/src@<sha1>` or `src/<sha1>`): trace-reader-entries.ts resolves
// a reference by every layout seen. Fields the zip never carried (suites) come
// back empty. Images, stored bodies and page resources are named by entry,
// never read here: the player reads each one from the zip when it shows it.
// Constants, event types, and pure helpers live in the sibling
// trace-reader-{constants,types,utils,groups,entries}.ts files.

import { unzipSync, strFromU8 } from 'fflate'
import {
  imageBytesDimensions,
  isMutationsTruncationMarker,
  isPageSeq,
  TRACE_ZIP_ENTRIES,
  type CommandLog,
  type NetworkRequest,
  type TraceLog,
  type TraceMutation,
  type TracePlayerData,
  type TracePlayerFrame
} from '@wdio/devtools-shared'

import { isEagerEntry, storedEntry } from './trace-reader-entries.js'
import { claimPageText } from './trace-reader-foreign-snapshots.js'
import { pageResourcesOf } from './trace-reader-page-resources.js'
import { buildSnapshotTextByCallId } from './trace-reader-snapshots.js'
import {
  openZip,
  ZIP_MAX_INFLATED_BYTES,
  type ZipIndex,
  type ZipSource
} from './zip-index.js'

// The app may import only this module from `trace`, so the sources it opens a zip over come through it.
export { bytesZipSource, type ZipSource } from './zip-index.js'
export { isEagerEntry } from './trace-reader-entries.js'
import {
  FRAME_RESOURCE_SUFFIXES,
  MUTATIONS_STREAM_SUFFIX,
  NETWORK_STREAM_SUFFIX,
  REVERSE_ACTION_MAP,
  STACKS_STREAM_SUFFIX,
  TRACE_STREAM_SUFFIX,
  UNREADABLE_ERROR_MESSAGE
} from './trace-reader-constants.js'
import type {
  AfterEvent,
  BeforeEvent,
  CategorizedEvents,
  ConsoleEvent,
  ContextOptionsEvent,
  FrameSnapshotEvent,
  HarSnapshot,
  MergedEvents,
  ScreencastFrameEvent,
  StdioEvent,
  TraceEntries,
  TraceZipEntries
} from './trace-reader-types.js'
import {
  buildActionTree,
  collectStructuralIds,
  isStructuralBefore
} from './trace-reader-groups.js'
import {
  actionLabel,
  attachSidecarStacks,
  buildConsoleLogs,
  buildMetadata,
  buildSources,
  errorMessageOf,
  harToNetworkRequest,
  paramsToArgs,
  responseBodyEntry,
  parseNdjson,
  orderEventsOf,
  pageErrorText,
  stackToCallSource
} from './trace-reader-utils.js'

function categorizeEvents(
  events: Record<string, unknown>[]
): CategorizedEvents {
  const befores = new Map<string, BeforeEvent>()
  const afters = new Map<string, AfterEvent>()
  const frameEvents: ScreencastFrameEvent[] = []
  const frameSnapshots: FrameSnapshotEvent[] = []
  const consoleEvents: (ConsoleEvent | StdioEvent)[] = []
  let ctx: ContextOptionsEvent | undefined
  for (const event of events) {
    switch (event.type) {
      case 'context-options':
        ctx = event as unknown as ContextOptionsEvent
        break
      case 'before': {
        const before = event as unknown as BeforeEvent
        befores.set(before.callId, before)
        break
      }
      case 'after': {
        const after = event as unknown as AfterEvent
        afters.set(after.callId, after)
        break
      }
      case 'screencast-frame':
        frameEvents.push(event as unknown as ScreencastFrameEvent)
        break
      case 'frame-snapshot':
        frameSnapshots.push(event as unknown as FrameSnapshotEvent)
        break
      case 'console':
      case 'stdout':
      case 'stderr':
        consoleEvents.push(event as unknown as ConsoleEvent | StdioEvent)
        break
      case 'event': {
        // An error the page threw and did not catch, which other writers record as an event rather than a console line.
        const text =
          event.method === 'pageError' ? pageErrorText(event.params) : undefined
        if (text !== undefined && typeof event.time === 'number') {
          consoleEvents.push({
            type: 'console',
            time: event.time,
            messageType: 'error',
            text
          })
        }
        break
      }
    }
  }
  return { ctx, befores, afters, frameEvents, frameSnapshots, consoleEvents }
}

// Anchors both encodings: our offsets (monotonicTime 0 → anchor = wallTime)
// and foreign monotonic readings (anchor = wallTime - monotonicTime).
function rebaseToEpoch(stream: CategorizedEvents): void {
  const ctx = stream.ctx
  const anchor = ctx ? ctx.wallTime - (ctx.monotonicTime ?? 0) : 0
  if (anchor === 0) {
    return
  }
  for (const before of stream.befores.values()) {
    before.startTime += anchor
  }
  for (const after of stream.afters.values()) {
    after.endTime += anchor
  }
  for (const frame of stream.frameEvents) {
    frame.timestamp += anchor
  }
  for (const event of stream.consoleEvents) {
    if (event.type === 'console') {
      event.time += anchor
    } else {
      event.timestamp += anchor
    }
  }
}

function mergeStreams(streams: CategorizedEvents[]): MergedEvents {
  const merged: MergedEvents = {
    ctxs: [],
    befores: new Map(),
    afters: new Map(),
    frameEvents: [],
    frameSnapshots: [],
    consoleEvents: []
  }
  for (const stream of streams) {
    if (stream.ctx) {
      merged.ctxs.push(stream.ctx)
    }
    for (const [callId, before] of stream.befores) {
      merged.befores.set(callId, before)
    }
    for (const [callId, after] of stream.afters) {
      merged.afters.set(callId, after)
    }
    merged.frameEvents.push(...stream.frameEvents)
    merged.frameSnapshots.push(...stream.frameSnapshots)
    merged.consoleEvents.push(...stream.consoleEvents)
  }
  return merged
}

function buildFrames(
  names: ReadonlySet<string>,
  frameEvents: ScreencastFrameEvent[]
): { frames: TracePlayerFrame[]; maxTime: number } {
  const frames: TracePlayerFrame[] = []
  let maxTime = 0
  for (const event of frameEvents) {
    const entry = storedEntry(
      names,
      event.file ?? event.sha1,
      FRAME_RESOURCE_SUFFIXES
    )
    if (!entry) {
      continue
    }
    frames.push({ timestamp: event.timestamp, entry })
    maxTime = Math.max(maxTime, event.timestamp)
  }
  frames.sort((a, b) => a.timestamp - b.timestamp)
  return { frames, maxTime }
}

/** The runner steps that wrap exactly one browser call (`stepId`): such a step is that call as the test wrote it. */
function soleCallSteps(befores: Map<string, BeforeEvent>): Set<string> {
  const calls = new Map<string, number>()
  for (const before of befores.values()) {
    if (before.stepId && before.stepId !== before.callId) {
      calls.set(before.stepId, (calls.get(before.stepId) ?? 0) + 1)
    }
  }
  return new Set(
    [...calls].filter(([, count]) => count === 1).map(([stepId]) => stepId)
  )
}

/** What a command row is read from: every event, and the steps that each stand for one call. */
interface CommandSources extends Pick<MergedEvents, 'befores' | 'afters'> {
  soleSteps: Set<string>
}

/** The id of the runner step a call stands for, when that step wraps this call alone. */
function soleStepOf(
  before: BeforeEvent,
  soleSteps: Set<string>
): string | undefined {
  return before.stepId && soleSteps.has(before.stepId)
    ? before.stepId
    : undefined
}

// A writer that records a browser call apart from the runner step it renders under keeps the failure the test
// reported (a failed assertion's expected and actual) on the step, and may give the call only a bare "failed".
// A step that stands for this call alone gives its error; under a step of several calls, a call that recorded no
// error of its own fails with the step, as each of them ran inside it.
function commandError(
  before: BeforeEvent,
  after: AfterEvent | undefined,
  { afters, soleSteps }: CommandSources
): { message: string } | undefined {
  const own = after?.error ?? after?.retriedError
  const sole = soleStepOf(before, soleSteps)
  const stepError =
    before.stepId && before.stepId !== before.callId
      ? afters.get(before.stepId)?.error
      : undefined
  return (sole ? stepError : undefined) ?? own ?? stepError
}

/** An action's label: the title of the runner step that stands for it alone, which reads as the test wrote it, else its own, else one built from its method; with the target a writer keeps apart (`subtitle`, such as a locator) after it. */
function actionTitle(
  before: BeforeEvent,
  { befores, soleSteps }: CommandSources
): string {
  const sole = soleStepOf(before, soleSteps)
  const step = sole ? befores.get(sole) : undefined
  const labelled = step?.title ? step : before
  const title =
    labelled.title ?? actionLabel(before.class, before.method, before.params)
  return labelled.subtitle ? `${title} ${labelled.subtitle}` : title
}

/** Reconstruct one CommandLog from its before/after events; its image is the player's `nearestFrame`. */
function reconstructCommand(
  before: BeforeEvent,
  after: AfterEvent | undefined,
  events: CommandSources,
  snapshotText?: string
): CommandLog {
  const endTime = after?.endTime ?? before.startTime
  const command: CommandLog = {
    command:
      REVERSE_ACTION_MAP[`${before.class}.${before.method}`] ?? before.method,
    args: paramsToArgs(before.params),
    // Show the trace-style label (`Element.fill("x")`); the command name above
    // still drives the UI's category colour and icon.
    title: actionTitle(before, events),
    startTime: before.startTime,
    timestamp: endTime
  }
  const error = commandError(before, after, events)
  if (error) {
    command.error = {
      name: 'Error',
      message: errorMessageOf(error) ?? UNREADABLE_ERROR_MESSAGE
    }
  }
  if (after?.result !== undefined) {
    command.result = after.result
  }
  const callSource = stackToCallSource(before.stack)
  if (callSource) {
    command.callSource = callSource
  }
  if (snapshotText) {
    command.snapshotText = snapshotText
  }
  if (after?.point) {
    command.point = after.point
  }
  const locator = before.params?.locator
  if (typeof locator === 'string') {
    command.selector = locator
  }
  if (isPageSeq(before.pageSeq)) {
    command.pageSeq = { doc: before.pageSeq.doc, seq: before.pageSeq.seq }
  }
  return command
}

function buildCommands(
  events: MergedEvents,
  files: TraceZipEntries
): {
  commands: CommandLog[]
  maxTime: number
  indexByCallId: Map<string, number>
} {
  const entries: { callId: string; command: CommandLog }[] = []
  const structural = collectStructuralIds(events.befores)
  const sources: CommandSources = {
    ...events,
    soleSteps: soleCallSteps(events.befores)
  }
  const snapshotByCallId = buildSnapshotTextByCallId(
    files,
    events.frameSnapshots
  )
  let maxTime = 0
  for (const [callId, before] of events.befores) {
    // Group markers are structure, not actions — as command rows their end
    // timestamp ties with the last action and steals the active highlight.
    if (isStructuralBefore(before, structural)) {
      continue
    }
    const after = events.afters.get(callId)
    const command = reconstructCommand(
      before,
      after,
      sources,
      snapshotByCallId.get(callId)
    )
    command.callId = callId
    maxTime = Math.max(maxTime, command.timestamp)
    entries.push({ callId, command })
  }
  entries.sort((a, b) => a.command.timestamp - b.command.timestamp)
  const indexByCallId = new Map(
    entries.map((entry, index) => [entry.callId, index])
  )
  linkIssuedRows(entries, events.befores, indexByCallId)
  return {
    commands: entries.map((entry) => entry.command),
    maxTime,
    indexByCallId
  }
}

/** Restore `id`/`parentId` between action rows, so the shared helpers that judge a row by the row that issued it read a trace as they read a live run. */
function linkIssuedRows(
  entries: { callId: string; command: CommandLog }[],
  befores: Map<string, BeforeEvent>,
  indexByCallId: Map<string, number>
): void {
  for (const { callId, command } of entries) {
    const parentCallId = befores.get(callId)?.parentId
    const parent =
      parentCallId === undefined ? undefined : indexByCallId.get(parentCallId)
    if (parent !== undefined) {
      entries[parent].command.id = parent
      command.parentId = parent
    }
  }
}

function parseNetworkStreams(
  { names, entries }: TraceEntries,
  streams: string[]
): Pick<TracePlayerData, 'responseBodies'> & {
  requests: NetworkRequest[]
} {
  const responseBodies: Record<string, string> = {}
  const requests = streams
    .flatMap((name) => parseNdjson(strFromU8(entries[name])))
    .filter((entry) => typeof entry.snapshot === 'object' && entry.snapshot)
    .map((entry, index) => {
      const snapshot = entry.snapshot as HarSnapshot
      const request = harToNetworkRequest(snapshot, index)
      const body = responseBodyEntry(snapshot, names)
      if (body && request.responseBody === undefined) {
        responseBodies[request.id] = body
      }
      return request
    })
  return Object.keys(responseBodies).length
    ? { requests, responseBodies }
    : { requests }
}

function parseMutationStreams(
  files: TraceZipEntries,
  names: string[]
): TraceMutation[] {
  // The `.mutations` NDJSON is TraceMutation JSON, minus the trailing
  // truncation marker; cast at this boundary like the HAR/action parsers.
  // Timestamps stay as written: they are page-side absolute wall ms, which is
  // the same timebase `rebaseToEpoch` puts the action streams on.
  return names
    .flatMap((name) => parseNdjson(strFromU8(files[name])))
    .filter(
      (entry) => !isMutationsTruncationMarker(entry)
    ) as unknown as TraceMutation[]
}

/** Categorize + rebase every `.trace` action stream, merge them, and fold in
 *  any `.stacks` sidecars — the event-stream prelude for `parseTraceZip`. */
function parseAndMergeEventStreams(
  files: TraceZipEntries,
  names: string[]
): MergedEvents {
  const streams = names
    .filter((name) => name.endsWith(TRACE_STREAM_SUFFIX))
    .map((name) => {
      const stream = categorizeEvents(parseNdjson(strFromU8(files[name])))
      rebaseToEpoch(stream)
      return stream
    })
  const merged = mergeStreams(streams)
  for (const name of names.filter((n) => n.endsWith(STACKS_STREAM_SUFFIX))) {
    attachSidecarStacks(merged.befores, strFromU8(files[name]))
  }
  return merged
}

function earliestWallTime(ctxs: ContextOptionsEvent[]): number {
  const wallTimes = ctxs
    .map((ctx) => ctx.wallTime)
    .filter((time) => Number.isFinite(time))
  return wallTimes.length ? Math.min(...wallTimes) : 0
}

/** A trace zip opened for reading: every entry name, and any entry's bytes on demand. */
export type TraceArchive = ZipIndex

/** Indexes a trace zip from its central directory, reading no entry yet. */
export function openTraceArchive(source: ZipSource): Promise<TraceArchive> {
  return openZip(source)
}

/** Eager entries inflated at once; a zip holds few, so this only bounds a hostile one. */
const EAGER_READ_CONCURRENCY = 8

/** Reads the entries the payload is built from, and nothing else, refusing a zip that declares more than a reader inflates at once; `onRead` hears the share of their bytes read so far. */
export async function readTraceEntries(
  archive: TraceArchive,
  maxBytes = ZIP_MAX_INFLATED_BYTES,
  onRead?: (share: number) => void
): Promise<TraceEntries> {
  const eager = [...archive.names].filter(isEagerEntry)
  const declared = eager.reduce(
    (total, name) => total + (archive.sizeOf(name) ?? 0),
    0
  )
  if (declared > maxBytes) {
    throw new Error(
      maxBytes === ZIP_MAX_INFLATED_BYTES
        ? 'The trace declares more data than the player reads'
        : `The trace declares ${declared} bytes to read, over the ${maxBytes}-byte limit`
    )
  }
  const entries: TraceZipEntries = {}
  let bytes = 0
  const readEntry = async (name: string) => {
    entries[name] = await archive.read(name)
    bytes += archive.sizeOf(name) ?? 0
    onRead?.(declared ? bytes / declared : 1)
  }
  for (let at = 0; at < eager.length; at += EAGER_READ_CONCURRENCY) {
    await Promise.all(
      eager.slice(at, at + EAGER_READ_CONCURRENCY).map(readEntry)
    )
  }
  return { names: archive.names, entries }
}

/** The first frame's pixel size, and the largest frame's declared length, which bounds how many frames the player holds at once. */
function withFrameSize(
  data: TracePlayerData,
  firstFrame: Uint8Array | undefined,
  sizeOf: (entry: string) => number | undefined
): TracePlayerData {
  const largest = Math.max(
    0,
    ...data.frames.map(({ entry }) => sizeOf(entry) ?? 0)
  )
  const size = firstFrame && imageBytesDimensions(firstFrame)
  return {
    ...data,
    ...(largest ? { frameBytes: largest } : {}),
    ...(size ? { frameSize: size } : {})
  }
}

/** The payload, plus the first frame's size read from its own entry. */
export async function buildTracePayload(
  entries: TraceEntries,
  archive: TraceArchive
): Promise<TracePlayerData> {
  const data = parseTraceEntries(entries)
  const first = data.frames[0]
  // An unreadable image costs the filmstrip its shape, never the whole trace.
  const image =
    first && (await archive.read(first.entry).catch(() => undefined))
  return withFrameSize(data, image, (entry) => archive.sizeOf(entry))
}

/** Opens nothing but the payload's entries and one frame of a trace zip. */
export async function readTracePayload(
  archive: TraceArchive,
  maxBytes?: number
): Promise<TracePlayerData> {
  return buildTracePayload(await readTraceEntries(archive, maxBytes), archive)
}

/** Parse an in-memory trace.zip buffer into a player payload, inflating only the entries `isEagerEntry` names. Pure (no I/O). */
export function parseTraceZip(zip: Uint8Array): TracePlayerData {
  const sizes = new Map<string, number>()
  const entries = unzipSync(zip, {
    filter: ({ name, originalSize }) => {
      sizes.set(name, originalSize)
      return isEagerEntry(name)
    }
  })
  const data = parseTraceEntries({ names: new Set(sizes.keys()), entries })
  const first = data.frames[0]?.entry
  return withFrameSize(
    data,
    first
      ? unzipSync(zip, { filter: ({ name }) => name === first })[first]
      : undefined,
    (entry) => sizes.get(entry)
  )
}

/** Build the player payload from a trace.zip's entry names and the bytes of its eager entries. */
export function parseTraceEntries(files: TraceEntries): TracePlayerData {
  const { names, entries } = files
  const sorted = [...names].filter(isEagerEntry).sort()
  const entriesWith = (suffix: string) =>
    sorted.filter((name) => name.endsWith(suffix))
  const merged = parseAndMergeEventStreams(entries, sorted)
  const { frames, maxTime: frameMax } = buildFrames(names, merged.frameEvents)
  const { commands, ...built } = buildCommands(merged, entries)
  const sources = claimPageText(commands, merged, names)
  const groups = buildActionTree(
    merged.befores,
    merged.afters,
    commands,
    built.indexByCallId
  )
  const startTime = earliestWallTime(merged.ctxs)
  const transcriptEntry = entries[TRACE_ZIP_ENTRIES.transcript]
  const transcript = transcriptEntry && strFromU8(transcriptEntry)
  const network = parseNetworkStreams(files, entriesWith(NETWORK_STREAM_SUFFIX))
  const pageResources = pageResourcesOf(files)
  const trace: TraceLog = {
    mutations: parseMutationStreams(
      entries,
      entriesWith(MUTATIONS_STREAM_SUFFIX)
    ),
    logs: [],
    consoleLogs: buildConsoleLogs(merged.consoleEvents),
    networkRequests: network.requests,
    metadata: buildMetadata(
      merged.ctxs.find((ctx) => ctx.browserName) ?? merged.ctxs[0]
    ),
    commands,
    sources: buildSources(merged.befores.values(), entries),
    suites: [],
    ...orderEventsOf(entries)
  }
  return {
    trace,
    frames,
    startTime,
    duration: Math.max(0, Math.max(frameMax, built.maxTime) - startTime),
    ...withoutAbsent({
      responseBodies: network.responseBodies,
      pageResources: pageResources.length ? pageResources : undefined,
      groups,
      transcript: transcript || undefined,
      snapshotSources: sources
    })
  }
}

/** `fields` without the ones that are undefined, so a zip that carried none leaves no key. */
function withoutAbsent<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as Partial<T>
}
