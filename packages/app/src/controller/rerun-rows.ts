import type { CommandLog } from '@wdio/devtools-shared'

import type { SuiteStatsFragment, TestStatsFragment } from './types.js'

type SuiteChunks = readonly Record<string, SuiteStatsFragment>[]

export interface RerunScope {
  /** The entry being rerun and everything in it, by uid. */
  own: ReadonlySet<string>
  /** Whether a test in it has yet to end. */
  running: boolean
  /** Whether one outside it has: the run it was started from still goes on. */
  othersRunning: boolean
}

const goesOn = ({ state }: TestStatsFragment) =>
  state === 'running' || state === 'pending'

/** Which tests a rerun of `uid` is about, and what is still running in and beside it. */
export function rerunScope(chunks: SuiteChunks, uid: string): RerunScope {
  const own = new Set([uid])
  const scope = { own, running: false, othersRunning: false }
  const visit = (suite: SuiteStatsFragment | undefined, within: boolean) => {
    if (!suite) {
      return
    }
    const inside = within || suite.uid === uid
    if (inside) {
      own.add(suite.uid)
    }
    for (const test of suite.tests ?? []) {
      const mine = inside || test?.uid === uid
      if (test && mine) {
        own.add(test.uid)
      }
      if (test && goesOn(test)) {
        scope[mine ? 'running' : 'othersRunning'] = true
      }
    }
    suite.suites?.forEach((child) => visit(child, inside))
  }
  chunks.forEach((chunk) =>
    Object.values(chunk).forEach((suite) => visit(suite, false))
  )
  return scope
}

/** The rows a rerun leaves alone. */
export function rowsBeside(
  commands: readonly CommandLog[],
  own: ReadonlySet<string>
): CommandLog[] {
  return commands.filter(({ testUid }) => !testUid || !own.has(testUid))
}
