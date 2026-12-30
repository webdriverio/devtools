import { TEST_STATE } from '@wdio/devtools-shared'

import { getTimestamp } from '../utils/helpers.js'
import {
  hasInFlight,
  settledOutcome,
  tallyOutcomes
} from '../utils/test-outcome.js'
import type { SuiteStatsFragment, TestStatsFragment } from './types.js'

/**
 * Pure suite-tree merge logic, lifted out of DataManagerController to keep it
 * testable and to drop ~280 lines from the controller class. The functions
 * take rerun-state explicitly via {@link MergeContext} so they don't depend on
 * module-level mutable state.
 */
export interface MergeContext {
  /** The tests a rerun is about, or the suites when it is of several: the
   *  tests beside them should stay frozen at their pre-rerun state. */
  activeRerunUids?: ReadonlySet<string>
  /** Set during a feature/scenario rerun — used to detect "child rerun" so
   *  sibling scenarios under the same feature aren't optimistically flipped
   *  back to 'pending' when the feature suite re-emits with state='pending'. */
  activeRerunSuiteUid?: string
}

/**
 * Stable identity key for a test/suite that survives reporter UID drift
 * across reruns. The reporter's signature counter can reassign UIDs when a
 * single scenario is rerun (e.g. Cucumber outline example 2 reruns alone and
 * gets the UID example 1 originally had). Matching by (file + featureLine +
 * fullTitle) lets the merge dedupe by stable identity instead of the unstable
 * uid.
 */
export function canonicalKey(
  item: TestStatsFragment | SuiteStatsFragment
): string | undefined {
  const file = item.file ?? ''
  const featureFile = item.featureFile ?? ''
  const featureLine = item.featureLine ?? ''
  const fullTitle = item.fullTitle ?? item.title ?? ''
  if (!file && !featureFile && !fullTitle) {
    return undefined
  }
  return `${file}::${featureFile}:${featureLine}::${fullTitle}`
}

/**
 * Rewrite each incoming item's uid to the matching existing entry's uid when
 * their canonical keys match. Lets rerun payloads merge into the original
 * rows even if the reporter assigned a different uid this time around.
 */
export function canonicalizeUids<
  T extends TestStatsFragment | SuiteStatsFragment
>(prev: T[], next: T[]): T[] {
  if (!next.length || !prev.length) {
    return next
  }
  const canonicalToUid = new Map<string, string>()
  for (const item of prev) {
    if (!item) {
      continue
    }
    const key = canonicalKey(item)
    if (key && !canonicalToUid.has(key)) {
      canonicalToUid.set(key, item.uid)
    }
  }
  return next.map((item) => {
    if (!item) {
      return item
    }
    const key = canonicalKey(item)
    if (!key) {
      return item
    }
    const stableUid = canonicalToUid.get(key)
    if (stableUid && stableUid !== item.uid) {
      return { ...item, uid: stableUid }
    }
    return item
  })
}

/** Names who sent each test: a field, since a merge makes new rows of these. */
export function noteTestWorkers(
  suites: readonly SuiteStatsFragment[],
  worker: number | undefined
): void {
  for (const suite of suites) {
    suite?.tests?.forEach((test) => test && (test.worker = worker))
    noteTestWorkers(suite?.suites ?? [], worker)
  }
}

export function mergeTests(
  prev: TestStatsFragment[] = [],
  next: TestStatsFragment[] = [],
  ctx: MergeContext
): TestStatsFragment[] {
  const map = new Map<string, TestStatsFragment>()
  prev?.forEach((test) => test && map.set(test.uid, test))

  const canonicalizedNext = canonicalizeUids(prev || [], next || [])

  canonicalizedNext.forEach((test) => {
    if (!test) {
      return
    }
    const existing = map.get(test.uid)
    const { activeRerunUids } = ctx

    // During a single-test rerun, keep the settled sibling tests frozen exactly
    // as they were before the rerun started. The backend can still emit suite-
    // wide updates for those siblings, but the UI should only change the
    // targeted test and its parent suite state. One another worker is still
    // running takes the result that worker reports.
    if (
      activeRerunUids &&
      !activeRerunUids.has(test.uid) &&
      existing &&
      !(hasInFlight(tallyOutcomes([existing])) && test.state !== 'pending')
    ) {
      map.set(test.uid, { ...existing })
      return
    }

    // Check if this test is a rerun (different start time)
    const isRerun =
      existing &&
      test.start &&
      existing.start &&
      getTimestamp(test.start) !== getTimestamp(existing.start)

    if (activeRerunUids && isRerun && test.state === 'pending' && existing) {
      // The incoming suite structure marks all tests as "pending" at start.
      // Preserve the ENTIRE existing record (including its old start time) so
      // that tests not part of the current rerun keep their previous results.
      // Crucially, keeping `existing.start` (the old run's timestamp) means
      // every subsequent update for this test during the new run still has a
      // different start time and therefore continues to be detected as a
      // rerun — preventing a later normal-merge from overwriting state/end.
      // When the test actually starts executing its state changes to "running"
      // (non-pending), which falls through to the replace branch below.
      map.set(test.uid, { ...existing })
      return
    }

    // Replace on rerun (non-pending incoming), merge on normal update
    map.set(
      test.uid,
      isRerun ? test : existing ? { ...existing, ...test } : test
    )
  })

  return Array.from(map.values())
}

export function mergeChildSuites(
  prev: SuiteStatsFragment[] = [],
  next: SuiteStatsFragment[] = [],
  ctx: MergeContext
): SuiteStatsFragment[] {
  const map = new Map<string, SuiteStatsFragment>()
  prev?.forEach((suite) => suite && map.set(suite.uid, suite))

  const canonicalizedNext = canonicalizeUids(prev || [], next || [])

  canonicalizedNext.forEach((suite) => {
    if (!suite) {
      return
    }
    const existing = map.get(suite.uid)
    map.set(suite.uid, existing ? mergeSuite(existing, suite, ctx) : suite)
  })

  return Array.from(map.values())
}

// When a new run starts the backend sends the feature suite with
// state: 'pending' before it has pushed any scenario children. Stale child
// suites preserved by mergeChildSuites must not keep their terminal states —
// mark them 'pending' so they render as a spinner instead of a stale check.
// Exception: child-scope rerun (activeRerunSuiteUid differs from the
// incoming feature suite's uid) — sibling scenarios keep terminal states.
//
// Also skipped during a SINGLE-TEST rerun, which `mergeTests` already freezes
// siblings for — this is the same rule for the other kind of sibling. A child
// suite on the path to the target re-reports its own state anyway, while one
// off the path never reports again, so flipping it to 'pending' left it
// spinning for the rest of the session. Reproduced on pytest, whose tree puts
// a class suite beside a module-level test: rerunning the module-level test
// left the class in flight with all its tests still showing green.
function resetStaleChildrenOnRerun(
  mergedSuites: SuiteStatsFragment['suites'] | undefined,
  incoming: SuiteStatsFragment,
  ctx: MergeContext
): SuiteStatsFragment['suites'] | undefined {
  const isChildRerun =
    !!ctx.activeRerunSuiteUid && ctx.activeRerunSuiteUid !== incoming.uid
  if (
    incoming.state !== 'pending' ||
    !mergedSuites ||
    isChildRerun ||
    ctx.activeRerunUids
  ) {
    return mergedSuites
  }
  return mergedSuites.map((s) =>
    s.state === 'passed' || s.state === 'failed'
      ? { ...s, state: 'pending' as const, end: undefined }
      : s
  )
}

// A retried suite resends only the new attempt's rows; a fresh run drops old hook rows, which a passing hook never replaces.
function testsCarriedInto(
  existing: SuiteStatsFragment,
  incoming: SuiteStatsFragment
): TestStatsFragment[] | undefined {
  if ((incoming.retries ?? 0) > (existing.retries ?? 0)) {
    return []
  }
  const startsAgain =
    !!existing.start &&
    !!incoming.start &&
    getTimestamp(existing.start) !== getTimestamp(incoming.start)
  return startsAgain
    ? existing.tests?.filter((test) => !test?.hook)
    : existing.tests
}

export function mergeSuite(
  existing: SuiteStatsFragment,
  incoming: SuiteStatsFragment,
  outer: MergeContext
): SuiteStatsFragment {
  // All of a suite that is rerun changes.
  const ctx = outer.activeRerunUids?.has(incoming.uid)
    ? { ...outer, activeRerunUids: undefined }
    : outer
  const mergedTests = mergeTests(
    testsCarriedInto(existing, incoming),
    incoming.tests,
    ctx
  )
  const mergedSuites = mergeChildSuites(existing.suites, incoming.suites, ctx)

  // Strip nullish state from incoming so it doesn't overwrite a valid existing
  // state. Nightwatch reporter may omit state fields entirely.
  const { tests, suites, ...incomingProps } = incoming
  void tests
  void suites
  if (incomingProps.state === undefined || incomingProps.state === null) {
    delete (incomingProps as Partial<SuiteStatsFragment>).state
  }

  // WDIO SuiteStats never carries 'state' on suite end → treat
  // undefined/null/pending the same.
  const incomingStateIsPendingOrUnset =
    incoming.state === 'pending' ||
    incoming.state === null ||
    incoming.state === undefined
  const incomingStateIsUnset =
    incoming.state === null || incoming.state === undefined

  const childStates = tallyOutcomes([...mergedTests, ...mergedSuites])

  // Keep 'running' when the backend hasn't reported a terminal state and any
  // child is still in flight — covers both Nightwatch (was 'running') and
  // WDIO (was 'passed' from previous run, now has new running children).
  const keepRunningState =
    incomingStateIsPendingOrUnset && hasInFlight(childStates)

  // Only derive a terminal state when the backend left it unset AND every
  // child has settled. Avoids deriving 'passed' from stale previous-run kids.
  const derivedCompletedState = incomingStateIsUnset
    ? settledOutcome(childStates)
    : undefined

  const finalSuites = resetStaleChildrenOnRerun(mergedSuites, incoming, ctx)

  return {
    ...existing,
    ...incomingProps,
    ...(keepRunningState
      ? { state: TEST_STATE.RUNNING }
      : incomingStateIsPendingOrUnset && derivedCompletedState
        ? { state: derivedCompletedState }
        : {}),
    tests: mergedTests,
    suites: finalSuites
  }
}

/** The root suites a `suites` context holds, keyed by uid; a chunk entry without a uid is skipped. */
export function suiteMapOf(
  chunks: readonly Record<string, SuiteStatsFragment>[]
): Map<string, SuiteStatsFragment> {
  const suiteMap = new Map<string, SuiteStatsFragment>()
  for (const chunk of chunks) {
    for (const [uid, suite] of Object.entries(chunk)) {
      if (suite?.uid) {
        suiteMap.set(uid, suite)
      }
    }
  }
  return suiteMap
}

/** The root suites of incoming `suites` frames, in order; empty chunks and uid-less entries are skipped. */
export function rootSuitesOf(
  payloads: readonly (Record<string, SuiteStatsFragment> | undefined)[]
): SuiteStatsFragment[] {
  return payloads.flatMap((chunk) =>
    Object.values(chunk ?? {}).filter((suite) => Boolean(suite?.uid))
  )
}
