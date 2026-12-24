// Shapes of the NDJSON events inside a trace.zip's `trace.trace` and the HAR
// snapshot shape from `trace.network`. Mirrors what trace-exporter.ts
// writes; consumed by the reader to reconstruct a player payload.

import type { HarTimings } from './trace-har.js'

export interface BeforeEvent {
  type: 'before'
  callId: string
  startTime: number
  class: string
  method: string
  params?: Record<string, unknown>
  stack?: { file: string; line?: number; column?: number }[]
  title?: string
  /** What the action acts on, kept apart from `title` by writers that split them (a locator); shown after it. */
  subtitle?: string
  /** Another tool's browser calls: the page the call ran on. */
  pageId?: string
  /** Foreign runner streams: the runner step a library call renders under. */
  stepId?: string
  /** Group/container step this event nests under. */
  parentId?: string
  /** Our extension, with `recordOrder`: unchecked here, the reader checks it before restoring CommandLog.pageSeq. */
  pageSeq?: unknown
}

export interface AfterEvent {
  type: 'after'
  callId: string
  endTime: number
  error?: { message: string }
  /** A poll's error under a wait that passed, restored onto CommandLog.error; the shared retriedRows keeps it neutral. */
  retriedError?: { message: string }
  /** Command return value, restored onto CommandLog.result. */
  result?: unknown
  /** Pointer hit point, restored onto CommandLog.point (A8 input marker). */
  point?: { x: number; y: number }
}

/** A filmstrip frame: named by the hash of a `resources/` entry (`sha1`), or by its own entry name (`file`) in writers that store frames by path. */
export interface ScreencastFrameEvent {
  type: 'screencast-frame'
  sha1?: string
  file?: string
  timestamp: number
}

/** Per-action DOM snapshot event. Always emitted (independent of the sparse/
 *  dense filmstrip), so it's the reliable anchor for per-command data: `callId`
 *  maps to the command and `wallTime` (the original snapshot ts) names the
 *  `-snapshot.txt` / `-elements.json` resources. */
export interface FrameSnapshotEvent {
  type: 'frame-snapshot'
  snapshot: {
    callId: string
    pageId: string
    wallTime: number
    /** `after@<callId>` from this writer; a foreign zip may name a `before@` one, or none. */
    snapshotName?: string
    /** Another tool's newer layout names the capture's moment here (`before`, `action`, `after`) in place of `snapshotName`. */
    phase?: string
    /** Another tool's captures: the frame a document belongs to, whose earlier captures its references resolve against. */
    frameId?: string
    frameUrl?: unknown
    isMainFrame?: boolean
    /** This writer's names the stored screenshot here; a foreign zip's name page resources. Untrusted, so read by shape. */
    resourceOverrides?: unknown
    /** The document: this writer's shows the screenshot (inlined in it before stored screenshots), another tool's the page. Untrusted, so read by shape. */
    html?: unknown
  }
}

export interface ConsoleEvent {
  type: 'console'
  time: number
  messageType: string
  text: string
  args?: { preview: string; value: unknown }[]
}

export interface StdioEvent {
  type: 'stdout' | 'stderr'
  timestamp: number
  text?: string
  /** Extension field restoring the test-vs-terminal origin; absent in foreign zips. */
  source?: 'test' | 'terminal'
  /** Extension field: which of the two a `stderr` line was logged as; absent in foreign and older zips. */
  level?: 'warn' | 'error'
}

export interface ContextOptionsEvent {
  type: 'context-options'
  wallTime: number
  /** Monotonic clock reading taken at `wallTime`; anchors monotonic event times. */
  monotonicTime?: number
  browserName?: string
  contextId?: string
  options?: { viewport?: { width: number; height: number } }
  /** Extension field naming the runner that recorded the zip; absent in foreign
   *  zips and in ours from before the field existed. Untrusted — narrowed
   *  through `isTestRunnerId` before it reaches `Metadata.runner`. */
  runner?: string
  /** Extension field naming the device the zip was recorded on. Same contract
   *  as `runner`: absent in foreign zips and in ours from before the field
   *  existed, and narrowed through `isDeviceInfo` on the way in. */
  device?: unknown
}

/** Sidecar `.stacks` shape: file table + per-call [fileIndex, line, column, function] frames. */
export interface SidecarStacks {
  files: string[]
  stacks: [number, [number, number, number, string][]][]
}

export interface HarContent {
  size: number
  mimeType: string
  /** Inline body; absent when the body lives in a `resources/` entry. */
  text?: string
  /** HAR body encoding — `base64` marks binary inline text. */
  encoding?: string
  /** Body resource name under `resources/` — sha1 hex, in foreign zips suffixed with a mime extension. */
  _sha1?: string
  /** The body's entry by its full name, which writers that name entries by path store in place of `_sha1`. */
  _file?: string
}

export interface HarSnapshot {
  startedDateTime: string
  time: number
  request: {
    method: string
    url: string
    headers: { name: string; value: string }[]
  }
  response?: {
    status: number
    statusText: string
    headers?: { name: string; value: string }[]
    content?: HarContent
    /** Why the browser gave up on the request; also written by other trace
     *  writers in the same format. */
    _failureText?: string
  }
  /** Phase durations; `-1` is HAR's "not applicable". Only a writer that
   *  measured phases carries the `dns`/`connect` keys. */
  timings?: Partial<HarTimings>
  /** Our writer's extension fields; a foreign zip carries neither. */
  _resourceType?: string
  _source?: string
  _replayed?: boolean
  _inFlight?: boolean
}

/** One stream's trace events grouped by kind for the reconstruction pipeline. */
export interface CategorizedEvents {
  ctx?: ContextOptionsEvent
  befores: Map<string, BeforeEvent>
  afters: Map<string, AfterEvent>
  frameEvents: ScreencastFrameEvent[]
  frameSnapshots: FrameSnapshotEvent[]
  consoleEvents: (ConsoleEvent | StdioEvent)[]
}

/** All streams' events combined; a zip may carry one context per stream. */
export interface MergedEvents extends Omit<CategorizedEvents, 'ctx'> {
  ctxs: ContextOptionsEvent[]
}

/** A trace.zip's unpacked entries, keyed by their path inside the zip. */
export type TraceZipEntries = Record<string, Uint8Array>

/** Every entry a trace.zip names, with the bytes of only those the payload is built from. */
export interface TraceEntries {
  names: ReadonlySet<string>
  entries: TraceZipEntries
}

/** An element of another tool's DOM snapshot, resolved; its children are elements and text. */
export interface DomElement {
  tag: string
  attributes: Record<string, string>
  children: DomNode[]
}

export type DomNode = string | DomElement
