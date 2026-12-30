import {
  indexRows,
  ownerResolver,
  type CommandLog
} from '@wdio/devtools-shared'

import { commandFinder } from '../components/sidebar/entry-actions.js'
import { rootEntries } from '../components/studio/story-source.js'

import type { SuiteStatsFragment } from './types.js'

type SuiteChunks = readonly Record<string, SuiteStatsFragment>[]

export interface RerunScope {
  /** The entries being rerun and everything in them, by uid. */
  own: ReadonlySet<string>
  /** Whether a test in it has yet to end. */
  running: boolean
  /** Whether the run it was started from still goes on: a test outside it has yet to end, or a suite, between two tests. */
  othersRunning: boolean
}

/** Which tests a rerun of these entries is about, and what is still running in and beside them. */
export function rerunScope(
  chunks: SuiteChunks,
  uids: Iterable<string>
): RerunScope {
  const rerun = new Set(uids)
  const own = new Set(rerun)
  const scope = { own, running: false, othersRunning: false }
  const visit = (suite: SuiteStatsFragment | undefined, within: boolean) => {
    if (!suite) {
      return
    }
    const inside = within || rerun.has(suite.uid)
    if (inside) {
      own.add(suite.uid)
    } else if (suite.state === 'running' && !suite.end) {
      scope.othersRunning = true
    }
    for (const test of suite.tests ?? []) {
      const mine = inside || (test && rerun.has(test.uid))
      if (test && mine) {
        own.add(test.uid)
      }
      if (test?.state === 'running' || test?.state === 'pending') {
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

/** The rows a rerun leaves alone: neither tagged as its own nor listed under it, since a Cucumber row's tag names no row of the tree. */
export function rowsBeside(
  commands: readonly CommandLog[],
  own: ReadonlySet<string>,
  suites: SuiteChunks
): CommandLog[] {
  const ownerOf = ownerResolver(indexRows(rootEntries(suites)), [...commands])
  return commands.filter(
    (command) =>
      !own.has(command.testUid ?? '') && !own.has(ownerOf(command) ?? '')
  )
}

/** Pages, console lines and requests name no test: those recorded under a command that is not in `left` go with it. */
export function recordedBeside<T extends { timestamp: number }>(
  rows: readonly T[],
  commands: readonly CommandLog[],
  left: readonly CommandLog[]
): T[] {
  const commandOf = commandFinder(commands)
  const kept = new Set(left)
  return rows.filter((row) => {
    const command = commandOf(row)
    return !command || kept.has(command)
  })
}
