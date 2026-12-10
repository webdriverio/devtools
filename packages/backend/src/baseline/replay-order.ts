import {
  compareOrderPlace,
  type CommandLog,
  type OrderedCommand,
  type PreservedAttempt,
  type ReplayOrder
} from '@wdio/devtools-shared'

/** The order an ordered replay follows: the preserved test's page events and the commands placed among them, each in
 *  recorded order. Undefined when the run recorded no order (`recordOrder` off, no page saw an event, or the adapter
 *  placed no command in it). */
export function replayOrder(
  attempt: Pick<PreservedAttempt, 'orderEvents' | 'commands'>
): ReplayOrder | undefined {
  const events = [...(attempt.orderEvents ?? [])].sort(compareOrderPlace)
  if (events.length === 0) {
    return undefined
  }
  const started = (row: CommandLog) => row.startTime ?? row.timestamp
  const commands = [...attempt.commands]
    .sort(
      (a, b) => started(a) - started(b) || (a.sequence ?? 0) - (b.sequence ?? 0)
    )
    .flatMap((row): OrderedCommand[] =>
      row.pageSeq ? [{ command: row.command, pageSeq: row.pageSeq }] : []
    )
  // With no command placed among them, a replay would hold every recorded request with no turn to release it on.
  return commands.length > 0 ? { events, commands } : undefined
}
