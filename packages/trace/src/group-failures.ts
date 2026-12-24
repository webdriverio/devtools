// Which test and step groups say themselves what they failed with: those that failed although none of their own actions did, such as a test that threw.

import { retryKeyOf } from '@wdio/devtools-shared'
import type { CommandLog, TestMetadataMap } from '@wdio/devtools-shared'

export interface GroupFailure {
  message: string
  /** The last row of the group, which can be opened and closed several times when tests ran side by side. */
  last: CommandLog
}

interface Seen {
  uid: string
  attempt: number
  last: CommandLog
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
    const { attempt = 0 } = command
    for (const [uid, seen] of [
      [command.testUid, tests],
      [command.stepUid, steps]
    ] as const) {
      if (uid) {
        const key = retryKeyOf(uid, attempt)
        seen.set(key, { uid, attempt, last: command })
        latest.set(uid, Math.max(latest.get(uid) ?? 0, attempt))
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
      (entry.attempt ?? latest.get(uid)) === attempt &&
      !told.has(key)
    ) {
      failures.set(key, { message: entry.error ?? 'The test failed', last })
      if (steps.get(key)?.last === last && last.testUid) {
        told.add(retryKeyOf(last.testUid, attempt))
      }
    }
  }
  return failures
}
