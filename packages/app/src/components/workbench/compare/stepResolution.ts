import {
  indexRows,
  ownerResolver,
  type CommandLog,
  type PreservedAttempt,
  type PreservedStep
} from '@wdio/devtools-shared'
import type {
  SuiteStatsFragment,
  TestStatsFragment
} from '../../../controller/types.js'
import {
  cleanErrorMessage,
  extractExpectedFromStepText,
  safeJson
} from './compareUtils.js'
import type { CompareSide } from './types.js'
import { getTestEntry } from '../../sidebar/test-entry-state.js'

/**
 * Walk the live suite tree to find the subtree rooted at `selectedTestUid`
 * and flatten its test entries into `PreservedStep[]` so the compare panel
 * can treat live and baseline data uniformly.
 *
 * Returns `[]` when the selected UID isn't found in any chunk (e.g. when the
 * user navigated to a stale UID that's no longer in the dashboard tree).
 */
function findSuiteByUid(
  s: SuiteStatsFragment | undefined,
  uid: string
): SuiteStatsFragment | undefined {
  if (!s) {
    return undefined
  }
  if (s.uid === uid) {
    return s
  }
  for (const child of s.suites ?? []) {
    const hit = findSuiteByUid(child, uid)
    if (hit) {
      return hit
    }
  }
  return undefined
}

/** One live test as the step shape the panel compares against a baseline. */
function testToStep(t: TestStatsFragment): PreservedStep {
  return {
    uid: t.uid,
    title: t.title,
    fullTitle: t.fullTitle,
    start: t.start ? new Date(t.start).getTime() : undefined,
    end: t.end ? new Date(t.end).getTime() : undefined,
    state: t.state,
    error: t.error
      ? {
          message: t.error.message,
          name: t.error.name,
          stack: t.error.stack
        }
      : undefined
  }
}

function flattenSuiteTests(s: SuiteStatsFragment, out: PreservedStep[]): void {
  for (const t of s.tests ?? []) {
    out.push(testToStep(t))
  }
  for (const child of s.suites ?? []) {
    flattenSuiteTests(child, out)
  }
}

/** A single live test by uid. Preserving from a test row records that test's
 *  uid, which names no suite — without this the panel finds no live steps and
 *  falls back to the whole unwindowed command stream. */
function findTestByUid(
  s: SuiteStatsFragment | undefined,
  uid: string
): TestStatsFragment | undefined {
  if (!s) {
    return undefined
  }
  const hit = (s.tests ?? []).find((t) => t.uid === uid)
  if (hit) {
    return hit
  }
  for (const child of s.suites ?? []) {
    const nested = findTestByUid(child, uid)
    if (nested) {
      return nested
    }
  }
  return undefined
}

export function liveStepsForUid(
  selectedTestUid: string | undefined,
  liveSuites: Array<Record<string, SuiteStatsFragment | undefined>> | undefined
): PreservedStep[] {
  if (!selectedTestUid || !liveSuites) {
    return []
  }
  let foundRoot: SuiteStatsFragment | undefined
  for (const chunk of liveSuites) {
    for (const root of Object.values(chunk)) {
      foundRoot = findSuiteByUid(root, selectedTestUid)
      if (foundRoot) {
        break
      }
    }
    if (foundRoot) {
      break
    }
  }
  if (foundRoot) {
    const out: PreservedStep[] = []
    flattenSuiteTests(foundRoot, out)
    return out
  }
  // Preserving from a test row records the TEST's uid, so the suite walk above
  // finds nothing. Resolve it as a single step: without this the panel reports no
  // live steps and compares the baseline against every command in the run.
  for (const chunk of liveSuites) {
    for (const root of Object.values(chunk)) {
      const test = findTestByUid(root, selectedTestUid)
      if (test) {
        return [testToStep(test)]
      }
    }
  }
  return []
}

/** Earliest step start to latest step end, a running step ending now; undefined when no step reports a bound. */
export function liveWindowFor(
  steps: readonly PreservedStep[],
  now: number = Date.now()
): { start: number; end: number } | undefined {
  const bounded = steps.filter(
    (s) => typeof s.start === 'number' || typeof s.end === 'number'
  )
  if (bounded.length === 0) {
    return undefined
  }
  let start = Number.POSITIVE_INFINITY
  let end = 0
  for (const s of bounded) {
    if (typeof s.start === 'number' && s.start < start) {
      start = s.start
    }
    end = Math.max(end, s.end ?? now)
  }
  // An unreported start is unknown, not unbounded: keep filtering by the end.
  return { start: Number.isFinite(start) ? start : 0, end }
}

/** The latest run's commands of the test or suite `uid`, placed as the tree places them: a check can be recorded just after its test's end, and parallel tests share their time. One the tree cannot place goes by the time window. Every command when the tree does not hold it. */
export function liveCommandsFor(
  uid: string | undefined,
  commands: readonly CommandLog[],
  suites: Record<string, SuiteStatsFragment>[] | undefined
): CommandLog[] {
  const window = liveWindowFor(liveStepsForUid(uid, suites))
  const index = indexRows(
    (suites ?? [])
      .flatMap((chunk) => Object.values(chunk))
      .filter((suite) => !suite.parent)
      .map((root) => getTestEntry(root, () => true))
  )
  const at = uid === undefined ? undefined : index.at.get(uid)
  if (!window || at === undefined) {
    return [...commands]
  }
  const own = new Set(
    index.rows.slice(at, index.rows[at].subtreeEnd).map((row) => row.uid)
  )
  const ownerOf = ownerResolver(index, [...commands])
  return commands.filter((command) => {
    const owner = ownerOf(command)
    const isOwn = owner ? own.has(owner) : command.timestamp <= window.end
    return isOwn && command.timestamp >= window.start
  })
}

/**
 * Find which preserved step a command belongs to, by timestamp containment.
 * The `side` selects whether to search the baseline's preserved steps or the
 * live (selected-uid) steps.
 */
export function findStepFor(
  cmd: CommandLog | undefined,
  side: CompareSide,
  baseline: PreservedAttempt | undefined,
  liveSteps: PreservedStep[]
): PreservedStep | undefined {
  if (!cmd?.timestamp) {
    return undefined
  }
  const steps = side === 'baseline' ? (baseline?.steps ?? []) : liveSteps
  const ts = cmd.timestamp
  return steps.find((s) => containsTimestamp(s, ts))
}

/** A step whose window never opened (a test still running, or one the runner
 *  reported without times) contains nothing. */
function containsTimestamp(step: PreservedStep, ts: number): boolean {
  return (
    typeof step.start === 'number' &&
    typeof step.end === 'number' &&
    ts >= step.start &&
    ts <= step.end
  )
}

/**
 * Pre-computed data for one side of a detail-block render. Pulling this out
 * of compare.ts's `#renderDetailBlock` lets the template stay focused on
 * markup and lets the computation be tested in isolation.
 */
export interface DetailBlockData {
  argsStr: string
  resultStr: string
  step: PreservedStep | undefined
  atFailureSite: boolean
  expected: unknown
  actual: unknown
  assertionMessage: string | undefined
  fallbackExpected: string | undefined
  stepText: string
}

export function computeDetailBlockData(
  cmd: CommandLog,
  step: PreservedStep | undefined,
  allCommandsOnSide: CommandLog[]
): DetailBlockData {
  const atFailureSite = isFailureSite(cmd, step, allCommandsOnSide)
  const expected =
    atFailureSite && step?.error?.expected !== undefined
      ? step.error.expected
      : atFailureSite
        ? step?.error?.matcherResult?.expected
        : undefined
  const actual =
    atFailureSite && step?.error?.actual !== undefined
      ? step.error.actual
      : atFailureSite
        ? step?.error?.matcherResult?.actual
        : undefined
  const rawAssertion = atFailureSite
    ? step?.error?.matcherResult?.message || step?.error?.message
    : undefined
  const assertionMessage = rawAssertion
    ? cleanErrorMessage(rawAssertion)
    : undefined
  const stepText = step?.fullTitle || step?.title || ''
  // Fallback: extract the expected from the Cucumber step text when the
  // assertion library didn't surface a structured expected value.
  const fallbackExpected =
    atFailureSite && expected === undefined && step?.state === 'failed'
      ? extractExpectedFromStepText(stepText)
      : undefined

  return {
    argsStr: safeJson(cmd.args),
    resultStr: safeJson(cmd.result),
    step,
    atFailureSite,
    expected,
    actual,
    assertionMessage,
    fallbackExpected,
    stepText
  }
}

/**
 * Identify the "failure site" of a failed step — either the command whose own
 * `error` is set (the WebDriver-level failure) OR the last command before the
 * step's end time (the assertion site, where the matcher threw).
 */
export function isFailureSite(
  cmd: CommandLog,
  step: PreservedStep | undefined,
  allCommandsOnSide: CommandLog[]
): boolean {
  if (!step || step.state !== 'failed') {
    return false
  }
  if (cmd.error?.message) {
    return true
  }
  // Several commands can share the step's last wall-clock ms, so the site is
  // the last of them in capture order — `cmd` is an element of the same list.
  const site = allCommandsOnSide.reduce<CommandLog | undefined>(
    (latest, c) =>
      containsTimestamp(step, c.timestamp) &&
      (!latest || c.timestamp >= latest.timestamp)
        ? c
        : latest,
    undefined
  )
  return !!site && site === cmd
}
