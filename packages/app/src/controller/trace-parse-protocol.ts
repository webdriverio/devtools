import type { TracePlayerData } from '@wdio/devtools-shared'

/** The step an open is on. */
export type TraceOpenPhase =
  'downloading' | 'reading' | 'unpacking' | 'building' | 'opened'

/** Told of each step, and with a `share` from 0 to 1 how far through it the open is, where that can be known. */
export type TraceOpenProgress = (phase: TraceOpenPhase, share?: number) => void

/** What the page posts to the trace reader: the zip to open, then entries of it to read. */
export type TraceReaderRequest =
  { type: 'open'; blob: Blob } | { type: 'entry'; id: number; name: string }

/** How an open ended: the payload, or why the zip is not a trace. */
export type TraceOpenResult =
  { type: 'done'; data: TracePlayerData } | { type: 'error'; message: string }

/** One entry's bytes, or why they could not be read. */
export type TraceEntryResult =
  | { type: 'entry'; id: number; blob: Blob }
  | { type: 'entry-error'; id: number; message: string }

/** What the trace reader posts back: phases then one open result, then a result per entry asked for. */
export type TraceReaderMessage =
  | { type: 'phase'; phase: TraceOpenPhase; share?: number }
  | TraceOpenResult
  | TraceEntryResult
