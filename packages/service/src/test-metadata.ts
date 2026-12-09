// Per-test metadata helpers shared between the before* and after* hooks so the
// state stamp in afterTest/afterScenario lands on the entry beforeTest created.

import {
  deterministicUid,
  errorMessage,
  type TestAttemptTracker
} from '@wdio/devtools-core'
import {
  FEATURE_FILE_RE,
  type TestMetadataMap,
  type TestStatus
} from '@wdio/devtools-shared'
import type { RetriedTest } from './types.js'

/** The subset of a WDIO afterTest/afterScenario hook result this adapter reads:
 *  pass/skip state, the error and the framework duration. */
export interface TestOutcomeResult {
  error?: unknown
  passed?: boolean
  skipped?: boolean
  duration?: number
}

/** The fields of @wdio/reporter's RunnerStats that carry a spec file's attempt. */
export interface SpecFileAttemptSource {
  specFileAttempt?: number
  retry?: number
  config?: { specFileRetries?: number }
}

/** 0-based attempt of a spec file run under `specFileRetries`: each rerun is a fresh worker. */
export function specFileAttemptOf(runner: SpecFileAttemptSource): number {
  if (typeof runner.specFileAttempt === 'number') {
    return runner.specFileAttempt
  }
  const specFileRetries = runner.config?.specFileRetries ?? 0
  const retry = runner.retry ?? 0
  return specFileRetries && retry <= specFileRetries ? retry : 0
}

export interface HookTest {
  file?: string
  title?: string
  fullTitle?: string
}

interface MochaSuite {
  title?: unknown
  parent?: unknown
}

interface MochaTest {
  title: string
  parent: MochaSuite
}

interface MochaContext {
  test?: unknown
  _runnable?: { file?: unknown }
}

function liveMochaTest(
  context: MochaContext | undefined
): MochaTest | undefined {
  const test = context?.test
  if (!test || typeof test !== 'object') {
    return undefined
  }
  const { title, parent } = test as Partial<MochaSuite>
  return typeof title === 'string' && parent && typeof parent === 'object'
    ? (test as MochaTest)
    : undefined
}

// The suite path joined by dots, as @wdio/mocha-framework titles the reporter's row (`Login.logs in`).
function dottedTitle(test: MochaTest): string {
  let title = test.title
  let suite = test.parent as MochaSuite | undefined
  while (suite && typeof suite.title === 'string' && suite.title) {
    title = `${suite.title}.${title}`
    suite = suite.parent as MochaSuite | undefined
  }
  return title
}

// Mocha's `parallelMode` keeps the spec only on the context's runnable, not on the test.
function specFile(
  test: HookTest | undefined,
  context: MochaContext | undefined
): string | undefined {
  const runnableFile = context?._runnable?.file
  return (
    test?.file || (typeof runnableFile === 'string' ? runnableFile : undefined)
  )
}

/** The reporter's row uid; Mocha's hook `test` is a spread copy without `fullTitle()`, so the title is rebuilt from `context.test`. */
export function hookTestUid(
  test: HookTest | undefined,
  context: unknown
): string | undefined {
  const mocha =
    context && typeof context === 'object'
      ? (context as MochaContext)
      : undefined
  const live = liveMochaTest(mocha)
  const title = live ? dottedTitle(live) : test?.fullTitle || test?.title
  if (!title) {
    return undefined
  }
  const file = specFile(test, mocha)
  return file ? deterministicUid(file, title) : title
}

/** Scenario key that separates scenario-outline example rows: they share a
 *  name, so the pickle's astNodeIds (distinct per row, stable across reruns)
 *  are folded in. beforeScenario and afterScenario derive it identically. */
export function cucumberScenarioUid(
  uri: string,
  name: string,
  astNodeIds?: readonly string[]
): string {
  return astNodeIds?.length
    ? deterministicUid(uri, name, astNodeIds.join(':'))
    : deterministicUid(uri, name)
}

// WDIO's cucumber result.error is Cucumber's formatted stackTrace string, not a message.
const FRAME_START = /^\s+at /
const FRAME_LOCATION = /:\d+(?::\d+)?\)?$/
const CAUSED_BY = /^\s*Caused by:/

const isBlank = (line: string) => line.trim() === ''
const isLocatedFrame = (line: string) =>
  FRAME_START.test(line) && FRAME_LOCATION.test(line.trimEnd())

/** For each line, whether it sits in a run of contiguous "at" lines that holds a located frame. */
function inLocatedRun(lines: readonly string[]): boolean[] {
  const result = new Array<boolean>(lines.length).fill(false)
  let runStart = -1
  let located = false
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && FRAME_START.test(lines[i]!)) {
      runStart = runStart < 0 ? i : runStart
      located ||= isLocatedFrame(lines[i]!)
    } else if (runStart >= 0) {
      result.fill(located, runStart, i)
      runStart = -1
      located = false
    }
  }
  return result
}

// The stack is the trailing run of "at" lines holding a located frame; a blank line ends it unless the run above holds one.
function stackStart(lines: readonly string[]): number {
  const locatedRun = inLocatedRun(lines)
  let start = lines.length
  let tailIsFrames = true
  let located = false
  let trailing = true
  let blankBelow = false
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    if (isBlank(line)) {
      blankBelow = !trailing
      continue
    }
    if (blankBelow && !locatedRun[i]) {
      tailIsFrames = false
    }
    trailing = false
    blankBelow = false
    if (CAUSED_BY.test(line)) {
      tailIsFrames = true
      located = false
    } else if (!FRAME_START.test(line)) {
      tailIsFrames = false
    } else if (tailIsFrames) {
      located ||= FRAME_LOCATION.test(line.trimEnd())
      if (located) {
        start = i
      }
    }
  }
  return start
}

function failureMessage(error: unknown): string | undefined {
  const lines = errorMessage(error).split('\n')
  return lines.slice(0, stackStart(lines)).join('\n') || undefined
}

/** Canonical test state from a WDIO afterTest/afterScenario result. */
export function resultToState(result: {
  passed?: boolean
  skipped?: boolean
}): TestStatus {
  if (result.skipped) {
    return 'skipped'
  }
  return result.passed ? 'passed' : 'failed'
}

/** True when a result represents a failed test (not passed, not skipped).
 *  Absent result → not failed (nothing ran to fail). */
export function isFailedResult(
  result?: Pick<TestOutcomeResult, 'passed' | 'skipped'>
): boolean {
  return result ? resultToState(result) === 'failed' : false
}

/** Stamp the final state, end time, framework duration and failure message
 *  (and, when known, the 0-based attempt) onto the metadata entry
 *  beforeTest/beforeScenario created. The error is reassigned on every stamp,
 *  so a passing retry clears the failed attempt's message. No-op when there's
 *  no entry. */
export function stampTestState(
  metadata: TestMetadataMap,
  uid: string,
  result: TestOutcomeResult | undefined,
  attempt: number | undefined,
  endTime: number
): void {
  const entry = metadata.get(uid)
  if (result && entry) {
    entry.state = resultToState(result)
    entry.endTime = endTime
    entry.durationMs =
      result.duration ??
      (entry.startTime === undefined ? undefined : endTime - entry.startTime)
    entry.error =
      isFailedResult(result) && result.error
        ? failureMessage(result.error)
        : undefined
    if (attempt !== undefined) {
      entry.attempt = attempt
    }
  }
}

/** The ledger uid of a test the reporter saw retried, matched on file and title (the reporter's uid and dotted fullTitle are its own); a Cucumber retry is always the current scenario's. */
export function retriedTestUid(
  metadata: TestMetadataMap,
  started: (uid: string) => boolean,
  test: RetriedTest,
  fallback: string | undefined
): string | undefined {
  // A step title can equal another scenario's name, so a feature file's retry is never matched by title.
  if (FEATURE_FILE_RE.test(test.file ?? '')) {
    return fallback
  }
  const named = (suffix: string) =>
    [...metadata].filter(
      ([uid, entry]) =>
        started(uid) &&
        entry.specFile === test.file &&
        (entry.title === suffix || entry.title.endsWith(` ${suffix}`))
    )
  const byTitle = named(test.title)
  const matches =
    byTitle.length > 1 && test.parent
      ? named(`${test.parent} ${test.title}`)
      : byTitle
  return matches.length === 1 ? matches[0][0] : fallback
}

/** Stamp a reporter `test:retry` failed in the ledger; a test it cannot name (a Cucumber step) is the current one, still open. */
export function recordRetriedAttempt(
  tracker: Pick<TestAttemptTracker, 'attemptFor' | 'recordOutcome'>,
  metadata: TestMetadataMap,
  { retried, current }: { retried: RetriedTest; current?: string }
): void {
  const started = (uid: string) => tracker.attemptFor(uid) !== undefined
  const uid = retriedTestUid(metadata, started, retried, current)
  if (uid) {
    tracker.recordOutcome(uid, 'failed')
  }
}
