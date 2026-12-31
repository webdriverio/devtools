export interface TestEntry {
  uid: string
  state?: string
  label: string
  callSource?: string
  children: TestEntry[]
  type: 'suite' | 'test'
  /** It stands for a failed hook rather than a test. */
  hook?: boolean
  specFile?: string
  fullTitle?: string
  featureFile?: string
  featureLine?: number
  suiteType?: string
  /** Wall-clock ms the entry started and ended; no end while it runs. */
  start?: number
  end?: number
  /** The connection that reported a live test: parallel workers' rows share their time. */
  worker?: number
  /** It passed only when it ran again. */
  retried?: boolean
}

import type { RunnerRequestBody } from '@wdio/devtools-shared'

export type { RunCapabilities, RunnerOptions } from '@wdio/devtools-shared'

/** What a sidebar row hands the explorer to launch: the run body's entry fields. */
export type TestRunDetail = Pick<
  RunnerRequestBody,
  | 'uid'
  | 'entryType'
  | 'specFile'
  | 'fullTitle'
  | 'label'
  | 'callSource'
  | 'configFile'
  | 'featureFile'
  | 'featureLine'
  | 'suiteType'
  | 'preserveBaseline'
  | 'replayFrom'
>

import type { TestStatus } from '@wdio/devtools-shared'

/** Detail for the `app-test-reveal` event. */
export interface RevealTestDetail {
  uid: string
  /** Someone asked for it, so what it is folded away in opens. */
  open?: boolean
}

/** What the tree can be narrowed to: a status, or the tests that passed only when they ran again. */
export type StatusFilter = TestStatus | 'retried'

/** Detail for the `app-status-filter` event: what the tree is narrowed to, or
 *  null when no status filter is active. */
export interface StatusFilterDetail {
  status: StatusFilter | null
}

/**
 * Enum-style accessor for the canonical TestStatus values. Use the
 * shared TestStatus type for type annotations; this object is for
 * readable value comparisons (`state === TestState.PASSED`).
 */
export const TestState = {
  PASSED: 'passed',
  FAILED: 'failed',
  RUNNING: 'running',
  SKIPPED: 'skipped',
  PENDING: 'pending'
} as const satisfies Record<string, TestStatus>

export type { TestStatus } from '@wdio/devtools-shared'

/** The `app-test-run` event's detail: what to launch, and how a replay the browser can be served nothing of is handled. */
export interface TestRunRequest extends TestRunDetail {
  /** Rerun live, with a notice, instead of refusing such a replay. */
  liveIfNothingToReplay?: boolean
  /** The save it is for. */
  save?: number
  /** Start once the worker of the run before has finished, rather than stop it. */
  afterRun?: boolean
  /** Several to run, by the suite they are in; the rest of this is then the first of them. */
  groups?: TestRunDetail[][]
}
