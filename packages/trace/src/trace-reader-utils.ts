// Pure helpers for reconstructing a player payload from trace.zip events.
// No I/O — the reader pipeline (trace-reader.ts) composes these.

import { strFromU8 } from 'fflate'
import { portableSha1Hex } from './sha1-portable.js'
import { storedEntry, storedSourceHash } from './trace-reader-entries.js'
import {
  headerContentType,
  isDeviceInfo,
  isOrderEvent,
  isRequestType,
  isTestRunnerId,
  NETWORK_CAPTURE_SOURCE,
  NETWORK_TIMING_PHASES,
  SAME_HEADER,
  stripAnsi,
  TRACE_ZIP_ENTRIES,
  TraceType,
  type ConsoleLog,
  type LogLevel,
  type Metadata,
  type NetworkRequest,
  type NetworkTimings,
  type OrderEvent,
  type RequestType,
  type TraceLog,
  type Viewport
} from '@wdio/devtools-shared'

import { isRecord } from './is-record.js'
import { LOG_LEVEL_SET } from './trace-reader-constants.js'
import type {
  BeforeEvent,
  ConsoleEvent,
  ContextOptionsEvent,
  HarContent,
  HarSnapshot,
  SidecarStacks,
  StdioEvent,
  TraceZipEntries
} from './trace-reader-types.js'

export function parseNdjson(text: string): Record<string, unknown>[] {
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

/** The `trace.order` lines that are `OrderEvent`s. A line this reader cannot read (a kind a newer writer added, or a
 *  damaged line) is skipped rather than failing the trace, with one warning: the sequence is an extra, the actions are the trace. */
function parseOrderEvents(text: string): OrderEvent[] {
  const events: OrderEvent[] = []
  const lines = text.split('\n').filter((line) => line.trim())
  let skipped = 0
  let firstProblem: string | undefined
  lines.forEach((line, index) => {
    const problem = orderLineProblem(line)
    if (typeof problem === 'string') {
      skipped++
      firstProblem ??= `line ${index + 1}: ${problem}`
    } else {
      events.push(problem)
    }
  })
  if (skipped) {
    console.warn(
      `trace.order: skipped ${skipped} of ${lines.length} lines this reader cannot read (first, ${firstProblem})`
    )
  }
  return events
}

/** The line's event, or why it is not one. */
function orderLineProblem(line: string): OrderEvent | string {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
  return isOrderEvent(parsed) ? parsed : 'not an order event'
}

/** The `trace.order` sequence a zip carries, as a TraceLog field; nothing when it carries none. */
export function orderEventsOf(
  entries: TraceZipEntries
): Pick<TraceLog, 'orderEvents'> {
  const entry = entries[TRACE_ZIP_ENTRIES.order]
  const orderEvents = entry ? parseOrderEvents(strFromU8(entry)) : []
  return orderEvents.length ? { orderEvents } : {}
}

// Reverse of buildActionEvents' params encoding: rebuild a positional args
// array from the semantic/indexed params object.
export function paramsToArgs(
  params: Record<string, unknown> | undefined
): unknown[] {
  if (!params) {
    return []
  }
  if ('selector' in params && 'value' in params) {
    return [params.selector, params.value]
  }
  if ('value' in params) {
    return [params.value]
  }
  if ('selector' in params) {
    return [params.selector]
  }
  if ('url' in params) {
    return [params.url]
  }
  const indexKeys = Object.keys(params)
    .filter((key) => /^\d+$/.test(key))
    .sort((a, b) => Number(a) - Number(b))
  return indexKeys.map((key) => params[key])
}

// Trace-viewer action label, built from class.method + the most meaningful
// param (value for fill/type, url for navigate, nothing for click) —
// matching what standard trace viewers render for the same trace.
export function actionLabel(
  cls: string,
  method: string,
  params: Record<string, unknown> | undefined
): string {
  const base = `${cls}.${method}`
  if (params) {
    if ('value' in params) {
      return `${base}("${String(params.value)}")`
    }
    if ('url' in params) {
      return `${base}("${String(params.url)}")`
    }
    if ('selector' in params) {
      return `${base}("${String(params.selector)}")`
    }
  }
  return `${base}()`
}

function headerArrayToRecord(
  headers: { name: string; value: string }[] | undefined
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const header of headers ?? []) {
    const before = out[header.name]
    out[header.name] =
      before !== undefined && /^set-cookie$/i.test(header.name)
        ? `${before}${SAME_HEADER}${header.value}`
        : header.value
  }
  return out
}

// Coarse resource type from mime so the Network panel can group requests.
function mimeToType(mimeType: string): RequestType {
  if (!mimeType) {
    return 'other'
  }
  if (mimeType.includes('html')) {
    return 'document'
  }
  if (mimeType.includes('javascript') || mimeType.includes('ecmascript')) {
    return 'script'
  }
  if (mimeType.includes('css')) {
    return 'stylesheet'
  }
  if (mimeType.startsWith('image/')) {
    return 'image'
  }
  if (mimeType.startsWith('font/') || mimeType.includes('font')) {
    return 'font'
  }
  if (mimeType.includes('json')) {
    return 'fetch'
  }
  return 'other'
}

const TEXTUAL_MIME_RE = /json|xml|javascript|ecmascript|^text\//

/** The content's mime type, else the response's `content-type` header: zips written before the writer filled it from the header carry `''` for page-captured fetch/XHR rows. */
function responseMimeType(snapshot: HarSnapshot): string {
  return (
    snapshot.response?.content?.mimeType ||
    headerContentType(headerArrayToRecord(snapshot.response?.headers))
  )
}

const isTextualMime = (mimeType: string): boolean =>
  TEXTUAL_MIME_RE.test(mimeType)

// Textual mimes only: binary bodies stay out of the string field.
function inlineResponseBody(
  content: HarContent | undefined,
  mimeType: string
): string | undefined {
  return isTextualMime(mimeType) &&
    typeof content?.text === 'string' &&
    content.encoding !== 'base64'
    ? content.text
    : undefined
}

/** The content-addressed `resources/<_sha1>` entry holding a textual body the HAR does not inline (`_sha1` is the resource filename, extension included when the writer added one). */
export function responseBodyEntry(
  snapshot: HarSnapshot,
  names: ReadonlySet<string>
): string | undefined {
  const content = snapshot.response?.content
  if (
    !(content?._sha1 ?? content?._file) ||
    !isTextualMime(responseMimeType(snapshot))
  ) {
    return undefined
  }
  return storedEntry(names, content._sha1 ?? content._file)
}

/** HAR marks a phase that does not apply as `-1`; the wire type omits it. */
function harPhase(value: number | undefined): number | undefined {
  return typeof value === 'number' && value >= 0 ? value : undefined
}

/** The measured phases, when the writer measured any. The writer's fallback
 *  for an unmeasured entry carries only `send`/`wait`/`receive`, with the
 *  whole duration as `wait`: not a measurement, so not restored. */
function restoreTimings(
  timings: HarSnapshot['timings']
): NetworkTimings | undefined {
  if (!timings || !('dns' in timings)) {
    return undefined
  }
  const restored: NetworkTimings = {}
  for (const phase of NETWORK_TIMING_PHASES) {
    const value = harPhase(timings[phase])
    if (value !== undefined) {
      restored[phase] = value
    }
  }
  return restored
}

export function harToNetworkRequest(
  snapshot: HarSnapshot,
  index: number
): NetworkRequest {
  const started = Date.parse(snapshot.startedDateTime)
  const startTime = Number.isFinite(started) ? started : 0
  // A foreign trace.zip (the reader accepts any standard-format zip) can carry
  // a pending or failed request with no response or content; default those.
  const response = snapshot.response
  const content = response?.content
  const mimeType = responseMimeType(snapshot)
  // HAR writes -1 where a value does not apply, which other writers use for a transport failure's status, an
  // unmeasured duration and an unknown size; read as-is they would be a status, a time and a size below zero.
  const status = Math.max(0, response?.status ?? 0)
  const measured = Number.isFinite(snapshot.time) && snapshot.time >= 0
  // An unmeasured row still ended: a missing endTime would read as a request still in flight.
  const timings = restoreTimings(snapshot.timings)
  const base = {
    id: String(index),
    url: snapshot.request.url,
    method: snapshot.request.method,
    timestamp: startTime,
    startTime,
    endTime: startTime + (measured ? snapshot.time : 0),
    ...(measured ? { time: snapshot.time } : {}),
    type: isRequestType(snapshot._resourceType)
      ? snapshot._resourceType
      : mimeToType(mimeType),
    ...(timings ? { timings } : {}),
    ...(snapshot._replayed === true ? { replayed: true as const } : {})
  }
  // A Resource Timing entry saw no response: HAR's required `status` was
  // written as 0, which read back as-is would render as a transport failure.
  if (snapshot._source === NETWORK_CAPTURE_SOURCE.RESOURCE_TIMING) {
    return {
      ...base,
      ...(status > 0 ? { status } : {}),
      ...(content?.size && content.size > 0 ? { size: content.size } : {}),
      source: NETWORK_CAPTURE_SOURCE.RESOURCE_TIMING
    }
  }
  const requestHeaders = headerArrayToRecord(snapshot.request.headers)
  // Its status 0 and 0 ms are HAR's placeholders: read as such, it would show as a transport failure.
  if (snapshot._inFlight) {
    const open: NetworkRequest = { ...base, requestHeaders }
    delete open.endTime
    delete open.time
    return open
  }
  const responseHeaders = headerArrayToRecord(response?.headers)
  const responseBody = inlineResponseBody(content, mimeType)
  return {
    ...base,
    status,
    statusText: response?.statusText ?? '',
    requestHeaders,
    responseHeaders,
    ...((content?.size ?? 0) >= 0 ? { size: content?.size ?? 0 } : {}),
    ...(response?._failureText ? { error: response._failureText } : {}),
    ...(responseBody !== undefined ? { responseBody } : {}),
    response: {
      fromCache: false,
      headers: responseHeaders,
      mimeType,
      status
    }
  }
}

// Reverse level mapping; foreign levels outside our union default to 'log'.
function fromTraceLevel(messageType: string): LogLevel {
  if (messageType === 'warning') {
    return 'warn'
  }
  return LOG_LEVEL_SET.has(messageType) ? (messageType as LogLevel) : 'log'
}

/** A zip written without `level` still says it in a logger's own line. */
function stdioLevel({ type, level, text = '' }: StdioEvent): LogLevel {
  if (type === 'stdout') {
    return 'log'
  }
  return level ?? (/\bWARN(ING)?\b/.test(text) ? 'warn' : 'error')
}

/** Map console/stdio events (already carrying absolute times) to console logs. */
export function buildConsoleLogs(
  consoleEvents: (ConsoleEvent | StdioEvent)[]
): ConsoleLog[] {
  const logs: ConsoleLog[] = consoleEvents.map((event) => {
    if (event.type === 'console') {
      return {
        type: fromTraceLevel(event.messageType),
        // A message the browser wrote itself, such as a failed load, carries its text with no arguments.
        args: event.args?.length
          ? event.args.map((arg) => arg.value)
          : [event.text],
        timestamp: event.time,
        source: 'browser' as const
      }
    }
    return {
      type: stdioLevel(event),
      args: [event.text ?? ''],
      timestamp: event.timestamp,
      // Our zips carry the origin; foreign stdio events default to terminal.
      source: event.source ?? ('terminal' as const)
    }
  })
  return logs.sort((a, b) => a.timestamp - b.timestamp)
}

// Older zips glued ':<line>[:<column>]' onto the frame's file (and shifted
// line/column); peel up to two numeric suffixes — the innermost is the real
// line. `at < 2` keeps bare Windows drive specs (`C:...`) intact.
function splitGluedLineSuffix(file: string): {
  file: string
  line?: number
} {
  let cleaned = file
  let line: number | undefined
  for (let pass = 0; pass < 2; pass++) {
    const at = cleaned.lastIndexOf(':')
    if (at < 2 || !/^\d+$/.test(cleaned.slice(at + 1))) {
      break
    }
    line = Number(cleaned.slice(at + 1))
    cleaned = cleaned.slice(0, at)
  }
  return { file: cleaned, line }
}

/** Rebuild the `<file>:<line>` callSource from an event's first stack frame. */
export function stackToCallSource(
  stack: BeforeEvent['stack']
): string | undefined {
  const frame = stack?.[0]
  if (!frame) {
    return undefined
  }
  const { file, line } = splitGluedLineSuffix(frame.file)
  return `${file}:${line ?? frame.line ?? 0}`
}

/** Fill in stacks from a sidecar `.stacks` entry (foreign zips store them there, keyed `call@<id>`). */
export function attachSidecarStacks(
  befores: Map<string, BeforeEvent>,
  stacksJson: string
): void {
  // Cast at the zip boundary: the sidecar is a single JSON document, not NDJSON.
  const parsed = JSON.parse(stacksJson) as Partial<SidecarStacks>
  if (!Array.isArray(parsed.files) || !Array.isArray(parsed.stacks)) {
    return
  }
  const paths = parsed.files
  for (const [id, frames] of parsed.stacks) {
    const before = befores.get(`call@${id}`)
    if (!before || before.stack?.length) {
      continue
    }
    before.stack = frames.flatMap(([fileIndex, line, column]) => {
      const file = paths[fileIndex]
      return file ? [{ file, line, column }] : []
    })
  }
}

/** Recover `sources` by matching stack-frame paths to the stored source named by the sha1 of each path, in any layout `storedSourceHash` reads. */
export function buildSources(
  befores: Iterable<BeforeEvent>,
  files: Record<string, Uint8Array>
): Record<string, string> {
  const sources: Record<string, string> = {}
  const byHash = new Map<string, Uint8Array>()
  for (const [name, data] of Object.entries(files)) {
    const hash = storedSourceHash(name)
    if (hash) {
      byHash.set(hash, data)
    }
  }
  if (!byHash.size) {
    return sources
  }
  for (const before of befores) {
    const rawFile = before.stack?.[0]?.file
    if (!rawFile) {
      continue
    }
    // Resources were written under the clean path's sha1; unglue before lookup.
    const { file } = splitGluedLineSuffix(rawFile)
    if (file in sources) {
      continue
    }
    const data = byHash.get(portableSha1Hex(file))
    if (data) {
      sources[file] = strFromU8(data)
    }
  }
  return sources
}

export function buildMetadata(ctx: ContextOptionsEvent | undefined): Metadata {
  const rawViewport = ctx?.options?.viewport ?? { width: 1280, height: 720 }
  const viewport: Viewport = {
    width: rawViewport.width,
    height: rawViewport.height,
    offsetLeft: 0,
    offsetTop: 0,
    scale: 1
  }
  const sessionId = ctx?.contextId?.split('@')[1]
  const device = isDeviceInfo(ctx?.device) ? ctx.device : undefined
  return {
    type: TraceType.Standalone,
    viewport,
    // A native session's browserName is normalized to `chromium` on the way
    // out, so the platform is put back from the device rather than left for a
    // reader to conclude a phone was a desktop Chrome.
    capabilities: ctx?.browserName
      ? {
          browserName: ctx.browserName,
          ...(device ? { platformName: device.platform } : {})
        }
      : undefined,
    ...(sessionId ? { sessionId } : {}),
    ...(isTestRunnerId(ctx?.runner) ? { runner: ctx.runner } : {}),
    ...(device ? { device } : {})
  }
}

/** An after event's error message when it is a string, without the terminal colour codes a runner may keep in it; a zip is untrusted input and may carry any value there. */
export function errorMessageOf(
  error: { message?: unknown } | undefined
): string | undefined {
  return typeof error?.message === 'string'
    ? stripAnsi(error.message)
    : undefined
}

/** The text of a page error event: its stack, which opens with its message, else `name: message`. Read by shape, as writers wrap the error differently (`{ error: { error } }` or `{ error }`). */
export function pageErrorText(params: unknown): string | undefined {
  const outer = isRecord(params) ? params.error : undefined
  const error = isRecord(outer) && isRecord(outer.error) ? outer.error : outer
  if (!isRecord(error) || typeof error.message !== 'string') {
    return undefined
  }
  if (typeof error.stack === 'string' && error.stack.includes(error.message)) {
    return stripAnsi(error.stack)
  }
  const name = typeof error.name === 'string' && error.name ? error.name : ''
  return stripAnsi(name ? `${name}: ${error.message}` : error.message)
}
