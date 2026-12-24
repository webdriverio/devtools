// Which test and step groups say themselves what they failed with: those that failed although none of their own actions did, such as a test that threw.

import { retryKeyOf, stepOwnerUid } from '@wdio/devtools-shared'
import type {
  CommandLog,
  TestMetadataEntry,
  TestMetadataMap
} from '@wdio/devtools-shared'

export interface GroupFailure {
  message: string
  /** The last row of the group, which can be opened and closed several times when tests ran side by side. */
  last: CommandLog
}

interface Seen {
  uid: string
  /** The attempt its rows say they ran in; most adapters leave it out. */
  attempt?: number
  last: CommandLog
}

// `||`: an error thrown without a message still failed the test.
const failureOf = (entry: TestMetadataEntry) => entry.error || 'The test failed'

/** A row of an attempt before the one its test's metadata speaks of. A row that names no attempt is told by its time. */
function isPastAttempt(
  { attempt, timestamp }: CommandLog,
  entry: TestMetadataEntry | undefined
): boolean {
  return (
    attempt === undefined &&
    Boolean(entry?.attempt) &&
    timestamp < (entry?.startTime ?? 0)
  )
}

/** By the uid of the group's path node; a failed step tells for its test too. */
export function groupFailures(
  rows: readonly { command: CommandLog; failed: boolean }[],
  metadata: TestMetadataMap | undefined
): Map<string, GroupFailure> {
  const told = new Set<string>()
  const [tests, steps] = [new Map<string, Seen>(), new Map<string, Seen>()]
  // Metadata without an attempt speaks of the last one there was.
  const latest = new Map<string, number>()
  for (const { command, failed } of rows) {
    const { attempt } = command
    for (const [uid, seen] of [
      [command.testUid, tests],
      [command.stepUid, steps]
    ] as const) {
      if (uid && !isPastAttempt(command, metadata?.get(uid))) {
        const key = retryKeyOf(uid, attempt ?? 0)
        seen.set(key, { uid, attempt, last: command })
        latest.set(uid, Math.max(latest.get(uid) ?? 0, attempt ?? 0))
        if (failed) {
          told.add(key)
        }
      }
    }
  }
  const failures = new Map<string, GroupFailure>()
  for (const [key, { uid, attempt, last }] of [...steps, ...tests]) {
    const entry = metadata?.get(uid)
    if (
      entry?.state === 'failed' &&
      ((attempt === undefined && !latest.get(uid)) ||
        (entry.attempt ?? latest.get(uid)) === (attempt ?? 0)) &&
      !told.has(key)
    ) {
      failures.set(key, { message: failureOf(entry), last })
      if (steps.get(key)?.last === last && last.testUid) {
        told.add(retryKeyOf(last.testUid, attempt ?? 0))
      }
    }
  }
  return failures
}

/** A row to open the group of each failed test that ran no action, such as one that threw before its first: it has none of its own to be seen by. In the order the tests ended. */
export function rowlessFailures(
  rows: readonly CommandLog[],
  metadata: TestMetadataMap | undefined
): GroupFailure[] {
  const shown = new Set(
    rows.flatMap(({ testUid, stepUid }) => [testUid, stepUid])
  )
  const isStep = (uid: string, { ancestry }: TestMetadataEntry) =>
    metadata?.has(stepOwnerUid(uid) ?? '') ||
    ancestry?.[ancestry.length - 1]?.kind === 'scenario'
  return [...(metadata ?? [])]
    .filter(
      ([uid, entry]) =>
        entry.state === 'failed' && !shown.has(uid) && !isStep(uid, entry)
    )
    .map(([testUid, entry]) => ({
      message: failureOf(entry),
      last: {
        command: '',
        args: [],
        testUid,
        startTime: entry.startTime,
        timestamp: entry.endTime ?? entry.startTime ?? 0
      }
    }))
    .sort((a, b) => a.last.timestamp - b.last.timestamp)
}
