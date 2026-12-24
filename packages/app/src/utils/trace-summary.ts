import {
  traceOutcome,
  type CommandLog,
  type TraceActionChild,
  type TraceOutcome,
  type TracePlayerData
} from '@wdio/devtools-shared'

export interface TraceRunSummary {
  outcome: TraceOutcome
  /** The test the trace holds, outermost suite first; absent unless it holds exactly one. */
  titlePath?: string[]
  /** The tests or suites side by side at the top of a trace that holds more than one. */
  tops?: string[]
  /** When the trace starts, which orders a run's traces as they ran. */
  startTime: number
  /** From its first action's start to its last one's end, in ms. */
  duration: number
}

/** A per-test zip nests its test in one chain of groups, suites first: their titles, and what the innermost holds. */
export function soleGroupChain(children: readonly TraceActionChild[]): {
  titles: string[]
  children: readonly TraceActionChild[]
} {
  const titles: string[] = []
  let level = children
  while (level.length === 1 && 'group' in level[0]) {
    titles.push(level[0].group.title)
    level = level[0].group.children
  }
  return { titles, children: level }
}

/** From the first action's start to the last one's end, in ms. */
export function actionsSpan(commands: readonly CommandLog[]): number {
  let first = Infinity
  let last = -Infinity
  for (const { startTime, timestamp } of commands) {
    first = Math.min(first, startTime ?? timestamp)
    last = Math.max(last, timestamp)
  }
  return Math.max(0, last - first)
}

export function summarizeTrace(data: TracePlayerData): TraceRunSummary {
  const { titles, children } = soleGroupChain(data.groups ?? [])
  const tops = children.flatMap((child) =>
    'group' in child ? [child.group.title] : []
  )
  return {
    outcome: traceOutcome(data),
    titlePath: titles.length ? titles : undefined,
    tops: titles.length || !tops.length ? undefined : tops,
    startTime: data.startTime,
    duration: actionsSpan(data.trace.commands)
  }
}

/** What a trace is called: its test, else the first of its tests, else its file. */
export const traceName = (label: string, summary?: TraceRunSummary): string =>
  summary?.titlePath?.[summary.titlePath.length - 1] ??
  summary?.tops?.[0] ??
  label

const TRACE_FILE_STEM = 'trace'

/** A name for a zip from its path: its folder for a per-test `trace.zip`, its own name otherwise. */
export function traceLabelFromPath(path: string): string {
  const parts = path.split('/').filter(Boolean)
  const name = parts[parts.length - 1] ?? path
  const stem = name.replace(/\.zip$/i, '')
  const folder = parts[parts.length - 2]
  return stem.toLowerCase() === TRACE_FILE_STEM && folder ? folder : stem
}
