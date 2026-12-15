import { compareNetwork } from './network-diff.js'
import type { CompareRun, NetworkComparison } from './types.js'

function sameList(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index])
}

function sameRun(a: CompareRun, b: CompareRun): boolean {
  return sameList(a.commands, b.commands) && sameList(a.requests, b.requests)
}

/**
 * `compareNetwork` that hands back its last result while its inputs hold the same rows, so opening a body or swapping
 * the columns does not compare every request again. Compare rebuilds its lists on each render, so rows are compared one
 * by one, not the lists themselves.
 */
export function memoizedCompareNetwork() {
  let last:
    | {
        baseline: CompareRun
        latest: CompareRun
        failureValue: string | undefined
        dataReplay: boolean
        result: NetworkComparison[]
      }
    | undefined
  return (
    baseline: CompareRun,
    latest: CompareRun,
    failureValue?: string,
    dataReplay = false
  ): NetworkComparison[] => {
    if (
      last &&
      last.failureValue === failureValue &&
      last.dataReplay === dataReplay &&
      sameRun(last.baseline, baseline) &&
      sameRun(last.latest, latest)
    ) {
      return last.result
    }
    const result = compareNetwork(baseline, latest, failureValue, dataReplay)
    last = { baseline, latest, failureValue, dataReplay, result }
    return result
  }
}
