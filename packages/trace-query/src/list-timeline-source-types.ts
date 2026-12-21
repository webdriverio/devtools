import type {
  ActionRow,
  ActionWindow,
  ConsoleLine,
  NetworkRow,
  Page,
  PageRequest
} from './types.js'

/** One test of a run's output folder: from its artifacts manifest, or, in a folder without one, from a zip's own rows. */
export interface ListedTest {
  /** From a manifest: with `specFile` and `sessionId`, the target `openTrace` takes. */
  uid?: string
  /** Absent for a zip that records no test, listed whole. */
  title?: string
  specFile?: string
  sessionId?: string
  /** The manifest's state of the final attempt; read from a zip's rows, `passed`, `failed` or `unknown`; `unreadable` for a zip that could not be opened or a manifest that could not be read. */
  outcome: string
  /** Attempts the manifest records, the final one included. */
  attempts?: number
  /** The zip the final attempt lives in, relative to the folder; absent when the run kept none or the manifest names one outside the folder. */
  zip?: string
  /** For a test read from a zip's rows: its `callId`, which `traceActions` takes as `group`. */
  callId?: string
  /** A manifest listed as `unreadable`: its file name in the folder. */
  manifest?: string
  /** Why a zip or manifest listed as `unreadable` could not be read. */
  reason?: string
}

export interface TimelineQuery extends PageRequest, ActionWindow {
  /** Keeps what happened at least partly inside the window, in ms from the trace's start; not with `action`. */
  fromMs?: number
  toMs?: number
}

/** A top-level action, a console line or a request, by kind, each with the fields its own listing gives; an action without the rows it issued. */
export type TimelineEntry =
  | ({ kind: 'action' } & Omit<ActionRow, 'children' | 'omittedChildren'>)
  | ({ kind: 'console' } & ConsoleLine)
  | ({ kind: 'request' } & NetworkRow)

export interface TimelinePage extends Page<TimelineEntry> {
  /** The origin a request's URL leaves out when it starts with `/`. */
  origin?: string
}

/** Where the source is wanted: an action's call site by its `callId`, or a `file` the trace captured and a `line` in it, never both. */
export interface TraceSourceRequest {
  callId?: string
  file?: string
  line?: number
  /** Lines on each side of the line asked for. */
  contextLines?: number
  /** Characters the whole result may take; context lines are dropped, then the marked line is cut, until it fits. */
  maxChars?: number
}

export interface TraceSource {
  /** The captured file, as the trace names it. */
  file: string
  line: number
  /** The lines around `line`, numbered, with `>` on `line` itself. */
  source: string[]
}
