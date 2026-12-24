import {
  isReplayReport,
  type PreservedAttempt,
  type ReplayReport,
  type RerunOutcome,
  type TestStatus
} from '@wdio/devtools-shared'

import type { NodeError, TimeWindowNode } from './types.js'
import { deriveState } from './utils.js'

/** The last rerun launched against a baseline. Kept after its test ends, so a framework retry's outcome replaces the first attempt's. */
interface TrackedRerun {
  uid: string
  replayed: boolean
  /** A replay's own report of how far it followed its recording, once its worker sent it. */
  report?: ReplayReport
  /** The test's end when the rerun was launched, on the runner's clock: only an attempt starting after it is the rerun's. */
  after?: number
}

/** The outcome of the rerun's attempt once it has ended passed or failed; undefined while it runs, or for an attempt from before the launch. */
/** A failure message kept with an outcome is cut here: Compare reads the value it received, near the top. */
const MAX_OUTCOME_MESSAGE = 2000

export function finishedOutcome(
  node: TimeWindowNode,
  state: TestStatus | undefined,
  after: number | undefined
): RerunOutcome | undefined {
  if (node.end === undefined) {
    return undefined
  }
  if (
    after !== undefined &&
    (node.start === undefined || node.start <= after)
  ) {
    return undefined
  }
  if (state !== 'passed' && state !== 'failed') {
    return undefined
  }
  const message = state === 'failed' ? node.error?.message : undefined
  return {
    status: state,
    finishedAt: node.end,
    ...(message ? { message: message.slice(0, MAX_OUTCOME_MESSAGE) } : {})
  }
}

/** The baseline with the outcome recorded under its rerun kind; undefined when that outcome is already recorded. */
export function withOutcome(
  baseline: PreservedAttempt,
  replayed: boolean,
  outcome: RerunOutcome
): PreservedAttempt | undefined {
  const kind = replayed ? 'replayed' : 'live'
  const current = baseline.rerunOutcomes?.[kind]
  if (
    current?.status === outcome.status &&
    current.finishedAt === outcome.finishedAt &&
    current.message === outcome.message &&
    JSON.stringify(current.report) === JSON.stringify(outcome.report)
  ) {
    return undefined
  }
  return {
    ...baseline,
    rerunOutcomes: { ...baseline.rerunOutcomes, [kind]: outcome }
  }
}

/** The baseline marked with the kind of rerun just launched against it (`networkReplayed`); undefined when it is
 *  already marked so. */
export function withReplayKind(
  baseline: PreservedAttempt,
  replayed: boolean
): PreservedAttempt | undefined {
  return baseline.networkReplayed === replayed
    ? undefined
    : { ...baseline, networkReplayed: replayed }
}

/** Which rerun's ending is recorded as an outcome, and of which kind. */
export class RerunTracker {
  #rerun: TrackedRerun | undefined
  #unexplained = false

  /** The rerun failed and no error of it has come yet. */
  get unexplained(): boolean {
    return this.#rerun !== undefined && this.#unexplained
  }

  /** Tracks the run being launched. A plain run (`replayed` undefined), a test with no baseline, or a test still running tracks none: a stopped attempt's ending cannot be told from the rerun's own. */
  track(
    uid: string,
    replayed: boolean | undefined,
    node: TimeWindowNode | undefined,
    hasBaseline: boolean
  ): void {
    const running = node?.start !== undefined && node.end === undefined
    this.#rerun =
      replayed !== undefined && hasBaseline && !running
        ? {
            uid,
            replayed,
            after: node?.end
          }
        : undefined
  }

  /**
   * A replayed rerun's worker reported how far its test followed the recording. Kept only for the rerun's own attempt
   * (started after the launch), so another test of the same process cannot speak for it; true when that attempt has
   * ended already, so its recorded outcome takes the report too.
   */
  reported(data: unknown, nodes: ReadonlyMap<string, TimeWindowNode>): boolean {
    const rerun = this.#rerun
    const node = rerun && nodes.get(rerun.uid)
    const own =
      node?.start !== undefined &&
      (rerun?.after === undefined || node.start > rerun.after)
    if (!rerun?.replayed || !own || !isReplayReport(data)) {
      return false
    }
    rerun.report = data
    return node.end !== undefined
  }

  /** Stops tracking the rerun of `uid`, or any rerun when no uid is given. */
  forget(uid?: string): void {
    if (uid === undefined || this.#rerun?.uid === uid) {
      this.#rerun = undefined
    }
  }

  /** The tracked test's baseline with its finished attempt recorded; undefined when nothing new ended. */
  record(
    baselines: ReadonlyMap<string, PreservedAttempt>,
    nodes: ReadonlyMap<string, TimeWindowNode>,
    /** A test's error, wherever its adapter reported it. */
    errorOf: (uid: string) => NodeError | undefined = (uid) =>
      nodes.get(uid)?.error
  ): PreservedAttempt | undefined {
    const rerun = this.#rerun
    const baseline = rerun && baselines.get(rerun.uid)
    const node = rerun && nodes.get(rerun.uid)
    if (!rerun || !baseline || !node) {
      return undefined
    }
    const state = deriveState(node, nodes)
    const ended = state === 'failed' && node.end !== undefined
    const outcome = finishedOutcome(
      ended ? { ...node, error: errorOf(rerun.uid) } : node,
      state,
      rerun.after
    )
    this.#unexplained = outcome?.status === 'failed' && !outcome.message
    return (
      outcome &&
      withOutcome(baseline, rerun.replayed, {
        ...outcome,
        ...(rerun.report ? { report: rerun.report } : {})
      })
    )
  }
}
