import {
  compareOrderPlace,
  replaysInOrder,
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
  if (!replaysInOrder(attempt)) {
    return undefined
  }
  const events = [...(attempt.orderEvents ?? [])].sort(compareOrderPlace)
  const started = (row: CommandLog) => row.startTime ?? row.timestamp
  const commands = [...attempt.commands]
    .sort(
      (a, b) => started(a) - started(b) || (a.sequence ?? 0) - (b.sequence ?? 0)
    )
    .flatMap((row): OrderedCommand[] =>
      row.pageSeq
        ? [
            {
              command: row.command,
              pageSeq: row.pageSeq,
              ...(row.pageSeqEnd ? { until: row.pageSeqEnd } : {}),
              ...(row.testUid ? { test: row.testUid } : {})
            }
          ]
        : []
    )
  return { events, commands }
}
