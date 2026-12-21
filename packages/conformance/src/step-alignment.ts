import {
  alignByKey,
  type KeyedAlignment,
  type KeyedHunk
} from '@wdio/devtools-trace/key-alignment'
import { SCENARIO_TESTS } from './constants.js'
import type { Lacks, NormalizedStep } from './types.js'

/** Steps only one side shows, between two steps both show. */
export type Hunk = KeyedHunk<NormalizedStep>

/** One scenario test's steps on both sides: the pairs both show, and the hunks between them. */
export interface AlignedTest extends KeyedAlignment<NormalizedStep> {
  test: number
}

export const stepKey = (s: NormalizedStep) => `${s.action} ${s.target}`.trim()

/** Whether a lack names this step: by its action, or by its action and target. */
export function lacked(lacks: Lacks, step: NormalizedStep): boolean {
  return (
    lacks.steps.includes(step.action) || lacks.steps.includes(stepKey(step))
  )
}

export function testLabel(test: number): string {
  return test === -1
    ? 'outside any test'
    : `test "${SCENARIO_TESTS[test]?.title ?? test}"`
}

/** Aligned within each scenario test, so a step is never paired with one from another test. */
export function alignSteps(
  a: NormalizedStep[],
  b: NormalizedStep[]
): AlignedTest[] {
  const tests = [...new Set([...a, ...b].map((s) => s.test))].sort(
    (x, y) => x - y
  )
  return tests.map((test) => ({
    test,
    ...alignByKey(
      a.filter((s) => s.test === test),
      b.filter((s) => s.test === test),
      stepKey
    )
  }))
}
