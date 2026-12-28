import type { CommandLog, TracePlayerFrame } from '@wdio/devtools-shared'

/** When the run's clock starts: its first picture or the start of its first action, whichever came first. The strip, the Log and the Console all count from it, so one moment reads the same in each. */
export function runStart(
  commands: readonly CommandLog[] = [],
  frames: readonly TracePlayerFrame[] = []
): number | undefined {
  let start = Infinity
  for (const { timestamp } of frames) {
    start = Math.min(start, timestamp)
  }
  for (const { startTime, timestamp } of commands) {
    start = Math.min(start, startTime ?? timestamp)
  }
  return Number.isFinite(start) ? start : undefined
}
