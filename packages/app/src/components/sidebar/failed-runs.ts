import type { Metadata, RunnerRequestBody } from '@wdio/devtools-shared'

import { runDetailOf, runRequestOf } from './run-detail.js'
import { isRunDisabledDetail } from './runnerCapabilities.js'
import type { TestEntry, TestRunDetail } from './types.js'

/** What runs everything that failed again, by the suite that holds it: each test, or what it is in where it cannot run alone. */
export function failedRuns(
  metadata: Metadata | undefined,
  roots: readonly TestEntry[]
): TestRunDetail[][] {
  const groups: TestRunDetail[][] = []
  /** Whether something now runs it again, by itself in `suite` or further down. */
  const visit = (entry: TestEntry, suite: TestRunDetail[]): boolean => {
    if (entry.state !== 'failed' || entry.hook) {
      return false
    }
    // A failed hook kept the tests after it from running.
    const hookFailed = entry.children.some(
      ({ hook, state }) => hook && state === 'failed'
    )
    if (!hookFailed && visitAll(entry.children)) {
      return true
    }
    const detail = runDetailOf(entry)
    if (isRunDisabledDetail(metadata, detail)) {
      return false
    }
    suite.push(detail)
    return true
  }
  const visitAll = (entries: readonly TestEntry[]): boolean => {
    const suite: TestRunDetail[] = []
    groups.push(suite)
    return entries.filter((entry) => visit(entry, suite)).length > 0
  }
  roots.forEach((root) => visitAll([root]))
  return groups.filter((runs) => runs.length)
}

/** One request that runs all of these, `parallel` suites at once. */
export function severalRequest(
  metadata: Metadata | undefined,
  groups: readonly TestRunDetail[][],
  parallel: number
): RunnerRequestBody {
  const requests = groups.map((group) =>
    group.map((detail) => runRequestOf(metadata, detail))
  )
  return { ...requests[0][0], groups: requests, parallel }
}
