import { computeSuiteSummary } from '../components/sidebar/suite-summary.js'
import type { SuiteStatsFragment } from './types.js'

/** Says when a live run fails for the first time, so that what failed is shown once and not again over whatever the viewer opens next. */
export class FailureWatch {
  #failed = 0
  #settled = 0
  #reported = false

  /** Whether `suites` hold the first failure since a run or rerun began, which its settled tests turning to running shows. */
  isFirstFailure(
    suites: Record<string, SuiteStatsFragment>[] | undefined
  ): boolean {
    const { failed, passed, skipped } = computeSuiteSummary(suites)
    const settled = failed + passed + skipped
    if (settled < this.#settled) {
      this.#reported = false
    }
    const isFirst = failed > this.#failed && !this.#reported
    this.#failed = failed
    this.#settled = settled
    this.#reported ||= isFirst
    return isFirst
  }
}
