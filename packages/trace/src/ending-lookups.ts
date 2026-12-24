import {
  mapCommandToAction,
  stripAnsi,
  type CommandLog,
  type TestMetadataMap,
  type TraceAction
} from '@wdio/devtools-shared'

/** The one way a lookup becomes a trace action; `trace-reader-constants` maps it back. */
export const LOOKUP_ACTION: TraceAction = { class: 'Element', method: 'find' }

const LOOKUP_COMMAND = /^(find(Child)?Elements?(FromShadowRoot)?|\$\$?)$/

const firstLine = (text: string) => stripAnsi(text).split('\n', 1)[0].trim()

/** The failed lookup a test ended on: the one its failure quotes, or where the runner reported no message, the last thing it did. */
function endingLookup(
  rows: readonly CommandLog[],
  failure?: string
): CommandLog | undefined {
  for (const row of [...rows].reverse()) {
    const lookup = LOOKUP_COMMAND.test(row.command)
    const message = lookup && row.error && firstLine(row.error.message)
    if (
      message &&
      row.parentId === undefined &&
      (failure === undefined || stripAnsi(failure).includes(message))
    ) {
      return row
    }
    if (failure === undefined && (lookup || mapCommandToAction(row.command))) {
      return undefined
    }
  }
  return undefined
}

/**
 * The trace action of each row, or null for one the trace leaves out. A lookup
 * is plumbing for the action after it, unless it is what its test failed on:
 * then it is the only row that says why.
 */
export function actionResolver(
  commands: readonly CommandLog[],
  testMetadata?: TestMetadataMap
): (command: CommandLog) => TraceAction | null {
  const byTest = new Map<string | undefined, CommandLog[]>()
  for (const command of commands) {
    const rows = byTest.get(command.testUid)
    if (rows) {
      rows.push(command)
    } else {
      byTest.set(command.testUid, [command])
    }
  }
  const ending = new Set<CommandLog>()
  for (const [uid, rows] of byTest) {
    const test = uid === undefined ? undefined : testMetadata?.get(uid)
    // A script has no test to report an outcome, so its last row speaks for it.
    if (uid === undefined || test?.state === 'failed') {
      const lookup = endingLookup(rows, test?.error)
      if (lookup) {
        ending.add(lookup)
      }
    }
  }
  return (command) =>
    ending.has(command) ? LOOKUP_ACTION : mapCommandToAction(command.command)
}
