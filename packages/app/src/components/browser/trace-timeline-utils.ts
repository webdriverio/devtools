import {
  nearestFrame,
  type CommandLog,
  type TraceActionChild,
  type TraceActionGroupNode,
  type TracePlayerFrame
} from '@wdio/devtools-shared'
import { runStart } from '../../utils/elapsed.js'
import { soleGroupChain } from '../../utils/trace-summary.js'
import {
  TICK_STEPS,
  TICK_TARGET_DIVISIONS
} from './trace-timeline-constants.js'

export function tickStep(
  durationMs: number,
  targetTicks = TICK_TARGET_DIVISIONS
): number {
  const raw = durationMs / targetTicks
  return (
    TICK_STEPS.find((step) => step >= raw) ?? TICK_STEPS[TICK_STEPS.length - 1]
  )
}

/** Ruler tick label: `500ms`, `3.5s`, `1:15`. */
export function formatTickLabel(ms: number): string {
  if (ms < 1_000) {
    return `${ms}ms`
  }
  if (ms < 60_000) {
    return `${(ms / 1_000).toFixed(1)}s`
  }
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1_000)
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

/** `m:ss.cc` timecode (e.g. 32_270ms → `0:32.27`). */
export function formatTimecode(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0
  const totalSeconds = Math.floor(safe / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  const centis = Math.floor((safe % 1000) / 10)
  return `${minutes}:${seconds.toString().padStart(2, '0')}.${centis
    .toString()
    .padStart(2, '0')}`
}

/** A stretch of the strip over which the page looked the same, as shares of its width. */
export interface FilmClip {
  from: number
  to: number
  /** Absent before the first capture. */
  frame?: TracePlayerFrame
}

/** What the page showed at `time`: the latest capture by then, none before the first. */
export function frameAt(
  frames: readonly TracePlayerFrame[],
  time: number
): TracePlayerFrame | undefined {
  const frame = nearestFrame(frames, time)
  return frame && frame.timestamp <= time ? frame : undefined
}

/** What the page showed over the recording: a clip starts where the page changed, but leaves the one before it room for its picture, so there are about `cells` of them at most. */
export function filmClips(
  { frames, start, duration }: TimeAxis,
  cells: number
): FilmClip[] {
  const room = duration / Math.max(1, Math.floor(cells))
  const end = start + duration
  const share = (time: number) => (time - start) / duration
  const clips: FilmClip[] = []
  for (let at = start; at < end;) {
    const frame = frameAt(frames, at)
    const change = frames.find(
      ({ timestamp, entry }) => timestamp > at && entry !== frame?.entry
    )
    const next = Math.min(
      end,
      change ? Math.max(change.timestamp, frame ? at + room : 0) : end
    )
    const last = clips[clips.length - 1]
    if (last?.frame && last.frame.entry === frame?.entry) {
      last.to = share(next)
    } else {
      clips.push({ from: share(at), to: share(next), frame })
    }
    at = next
  }
  // The page it ended on is often captured in the last instant, with no width of its own.
  const last = clips[clips.length - 1]
  const final = frames[frames.length - 1]
  if (last && final && last.frame?.entry !== final.entry) {
    const from = 1 - room / duration
    if (last.from < from) {
      last.to = from
      clips.push({ from, to: 1, frame: final })
    } else {
      last.frame = final
    }
  }
  return clips
}

/** The tests, or suites, side by side at the top of a trace that holds more than one; none for a trace of one test. */
export function topGroups(
  groups: readonly TraceActionChild[] = []
): TraceActionGroupNode[] {
  const tops = soleGroupChain(groups).children.flatMap((child) =>
    'group' in child ? [child.group] : []
  )
  return tops.length > 1 ? tops : []
}

/** The strip's time axis: the actions in time order and the span they and the frames cover. */
export interface TimeAxis {
  commands: CommandLog[]
  frames: TracePlayerFrame[]
  sorted: CommandLog[]
  /** The actions no other action ran around, which the strip draws a bar for. */
  outermost: CommandLog[]
  start: number
  duration: number
}

/** Drops every action that ran inside another: a wait's own polls, a matcher's reads. */
export function outermostSpans(sorted: readonly CommandLog[]): CommandLog[] {
  const startOf = (command: CommandLog) =>
    command.startTime ?? command.timestamp
  const out: CommandLog[] = []
  let end = -Infinity
  for (const command of [...sorted].sort(
    (a, b) => startOf(a) - startOf(b) || b.timestamp - a.timestamp
  )) {
    if (startOf(command) >= end || command.timestamp > end) {
      out.push(command)
      end = command.timestamp
    }
  }
  return out
}

export function timeAxis(
  commands: CommandLog[],
  frames: TracePlayerFrame[]
): TimeAxis {
  const sorted = [...commands].sort(
    (a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0)
  )
  const from = runStart(commands, frames) ?? 0
  const end = Math.max(
    frames[frames.length - 1]?.timestamp ?? 0,
    sorted[sorted.length - 1]?.timestamp ?? 0
  )
  return {
    commands,
    frames,
    sorted,
    outermost: outermostSpans(sorted),
    start: from,
    duration: Math.max(1, end - from)
  }
}
