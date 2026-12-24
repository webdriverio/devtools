import type { CommandLog } from '../types.js'

const issuedBefore = (row: CommandLog, sequence: number): boolean =>
  (row.sequence ?? Infinity) < sequence

/** When the last of the rows the test issued before `sequence` ended. Nightwatch runs what a test queued one after another, so the next one starts no earlier. */
export function endOfRowsBefore(
  sequence: number | undefined,
  commandsLog: readonly CommandLog[]
): number {
  return commandsLog.reduce(
    (end, row) =>
      issuedBefore(row, sequence ?? -1) ? Math.max(end, row.timestamp) : end,
    Number.NEGATIVE_INFINITY
  )
}

/** The same for a row that ends now, while the log is still in the order the rows ended: read from the newest, or a long run would cost more per command. */
export function endOfPreviousRow(
  sequence: number | undefined,
  commandsLog: readonly CommandLog[]
): number {
  for (let i = commandsLog.length - 1; i >= 0; i--) {
    if (issuedBefore(commandsLog[i], sequence ?? -1)) {
      return commandsLog[i].timestamp
    }
  }
  return Number.NEGATIVE_INFINITY
}
