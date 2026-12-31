import type { RunPlanWsPayload } from '@wdio/devtools-shared'
import type {
  SuiteStatsFragment,
  TestStatsFragment
} from '../../controller/types.js'
import {
  deriveOutcome,
  tallyOutcomes,
  type GroupOutcome,
  type StateTally
} from '../../utils/test-outcome.js'

/** The card counts states the same way the tree derives them, so the tally is
 *  the shared one under a name the summary reads better with. */
export type SuiteSummary = StateTally
export type RunStatus = GroupOutcome

/**
 * The headline run state shown in the status pill — the same derivation the
 * tree rows use, so a run can never read "Idle" next to a green suite.
 */
export { deriveOutcome as deriveRunStatus } from '../../utils/test-outcome.js'

// A rerun empties its suite until the first test reports, and a spec that fails to load reports none: the suite then stands for them.
const standsForItsTests = (suite: SuiteStatsFragment): boolean =>
  !suite.tests?.length &&
  !suite.suites?.length &&
  (suite.state === 'running' || suite.state === 'failed')

function testsOf(
  suite: SuiteStatsFragment
): (TestStatsFragment | SuiteStatsFragment)[] {
  return [
    ...(standsForItsTests(suite) ? [suite] : []),
    ...(suite.tests ?? []).filter(Boolean),
    ...(suite.suites ?? []).filter(Boolean).flatMap(testsOf)
  ]
}

/** Deduped by uid the way the explorer renders them. */
function rootsOf(
  suites: Record<string, SuiteStatsFragment>[] | undefined
): SuiteStatsFragment[] {
  const roots = (suites ?? [])
    .flatMap((chunk) => Object.values(chunk))
    .filter((suite) => suite && !suite.parent)
  return [...new Map(roots.map((suite) => [suite.uid, suite])).values()]
}

/**
 * Count leaf tests by state across the suite tree. Nested suites carry a
 * `parent` and are reached via recursion, so counting only roots avoids
 * double-counting the flat registry entries.
 */
export function computeSuiteSummary(
  suites: Record<string, SuiteStatsFragment>[] | undefined
): SuiteSummary {
  return tallyOutcomes(rootsOf(suites).flatMap(testsOf))
}

/** It is on only once it passed: a rerun keeps the mark of the run before until then. */
export const isRetried = ({
  retried,
  state
}: Pick<TestStatsFragment, 'retried' | 'state'>): boolean =>
  Boolean(retried) && state === 'passed'

/** How many tests passed only when they ran again. */
export function countRetried(
  suites: Record<string, SuiteStatsFragment>[] | undefined
): number {
  return rootsOf(suites)
    .flatMap(testsOf)
    .filter((test) => isRetried(test as TestStatsFragment)).length
}

/**
 * The run's numbers and state. While a plan is there the run goes on, even when
 * every test it has reported so far is done, and the tests its files have yet
 * to report count towards the total.
 */
export function runProgress(
  suites: Record<string, SuiteStatsFragment>[] | undefined,
  plan: RunPlanWsPayload | undefined
): { summary: SuiteSummary; status: RunStatus } {
  const summary = computeSuiteSummary(suites)
  if (!plan?.files || !summary.total) {
    return { summary, status: deriveOutcome(summary) }
  }
  const reported = new Map<string, number>()
  for (const root of rootsOf(suites)) {
    const file = root.file ?? ''
    // A file that failed to load has no more tests to come.
    const tests =
      root.state === 'failed' && standsForItsTests(root)
        ? Number.POSITIVE_INFINITY
        : testsOf(root).length
    reported.set(file, (reported.get(file) ?? 0) + tests)
  }
  const toCome = Object.entries(plan.files)
    .map(([file, tests]) => Math.max(0, tests - (reported.get(file) ?? 0)))
    .reduce((sum, tests) => sum + tests, 0)
  return {
    summary: {
      ...summary,
      total: summary.total + toCome,
      pending: summary.pending + toCome
    },
    status: 'running'
  }
}
