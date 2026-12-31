import { MASKED_VALUE } from '@wdio/devtools-shared'

import { getTimestamp } from '../utils/helpers.js'
import { STOPPED_ERROR } from './mark-running.js'
import { canonicalKey } from './suite-merge.js'
import type { SuiteStatsFragment, TestStatsFragment } from './types.js'

/** What is known of a test that failed since Run all. */
interface Failure {
  start?: number
  /** A source file is not what it was when it failed, which may be why it passes. */
  edited?: boolean
  passed?: boolean
  /** It passed in a run before this one, so what this one reads says nothing of it. */
  settled?: boolean
}

/** Tests under their name, since a rerun can give one another uid, and their suite, since the examples of an outline share the names of their steps. */
const testsOf = (suite: SuiteStatsFragment): [string, TestStatsFragment][] => [
  ...(suite.tests ?? [])
    .filter(Boolean)
    .map((test): [string, TestStatsFragment] => [
      `${suite.uid}::${canonicalKey(test) ?? test.uid}`,
      test
    ]),
  ...(suite.suites ?? []).filter(Boolean).flatMap(testsOf)
]

const startOf = ({ start }: TestStatsFragment): number | undefined =>
  start && getTimestamp(start)

/** Whether `text` is what `masked` was before its passwords were hidden. */
function fits(masked: string, text: string): boolean {
  const [first, ...rest] = masked.split(MASKED_VALUE)
  const last = rest.pop()
  if (last === undefined || !text.startsWith(first)) {
    return false
  }
  let at = first.length
  for (const part of rest) {
    const found = text.indexOf(part, at)
    if (found < 0) {
      return false
    }
    at = found + part.length
  }
  return text.length - last.length >= at && text.endsWith(last)
}

/** Whether two lines that each hide other passwords can be the same one: any text between their masks can. */
function canBeSame(a: string, b: string): boolean {
  if (!a.includes(MASKED_VALUE) || !b.includes(MASKED_VALUE)) {
    return fits(a, b) || fits(b, a)
  }
  const [startA, startB] = [a, b].map((line) => line.split(MASKED_VALUE)[0])
  const [endA, endB] = [a, b].map((line) =>
    line.slice(line.lastIndexOf(MASKED_VALUE) + MASKED_VALUE.length)
  )
  return (
    (startA.startsWith(startB) || startB.startsWith(startA)) &&
    (endA.endsWith(endB) || endB.endsWith(endA))
  )
}

/** Each worker hides the passwords it has seen so far, so one file arrives in several versions. */
function isSameSource(a: string, b: string): boolean {
  if (a === b) {
    return true
  }
  const others = b.split('\n')
  const lines = a.split('\n')
  return (
    lines.length === others.length &&
    lines.every(
      (line, at) => line === others[at] || canBeSame(line, others[at])
    )
  )
}

/** Tells which tests failed and then passed when they ran again: a rerun takes the failure itself out of the tree. */
export class RetryWatch {
  #failures = new Map<string, Failure>()

  /** Sets `retried` on the tests in `suites` that passed only after a failure. */
  mark(suites: readonly SuiteStatsFragment[]): void {
    // Steps of one scenario can share a name too.
    const byName = new Map<string, TestStatsFragment[]>()
    for (const [name, test] of suites.flatMap(testsOf)) {
      byName.set(name, [...(byName.get(name) ?? []), test])
    }
    for (const [name, tests] of byName) {
      const retried = this.#passedOnRetry(name, tests)
      tests.forEach((test) => (test.retried = retried || undefined))
    }
  }

  /** What passed so far did so before anything this run reads. */
  runStarted(): void {
    for (const failure of this.#failures.values()) {
      failure.settled = failure.passed
    }
  }

  /**
   * Takes in the source files a run read, and tells whether one was edited: that can be why a test passes.
   * They can arrive after its result, so the tests are to be marked again.
   */
  sourcesRead(
    known: Record<string, string>,
    read: Record<string, string>
  ): boolean {
    if (
      Object.entries(read).every(
        ([file, text]) => !known[file] || isSameSource(known[file], text)
      )
    ) {
      return false
    }
    for (const failure of this.#failures.values()) {
      failure.edited ||= !failure.settled
    }
    return true
  }

  /** Every test runs anew. */
  forget(): void {
    this.#failures.clear()
  }

  #passedOnRetry(name: string, tests: TestStatsFragment[]): boolean {
    const known = this.#failures.get(name)
    const failed = tests.find(
      ({ state, error }) => state === 'failed' && error?.name !== STOPPED_ERROR
    )
    if (failed) {
      const start = startOf(failed)
      if (!known || known.passed || known.start !== start) {
        this.#failures.set(name, { start })
      }
      return false
    }
    if (!known || tests.some(({ state }) => state !== 'passed')) {
      return false
    }
    if (known.edited) {
      this.#failures.delete(name)
      return false
    }
    known.passed = true
    return true
  }
}
