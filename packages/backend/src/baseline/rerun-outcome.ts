import {
  isReplayDivergence,
  type PreservedAttempt,
  type ReplayDivergence,
  type RerunOutcome,
  type TestStatus
} from '@wdio/devtools-shared'

import type { TimeWindowNode } from './types.js'
import { deriveState } from './utils.js'

/** The last rerun launched against a baseline. Kept after its test ends, so a framework retry's outcome replaces the first attempt's. */
interface TrackedRerun {
  uid: string
  replayed: boolean
  /** A replay launched in strict mode. */
  strict?: boolean
  /** Where that strict replay first left its recording, once its worker reported it. */
  divergence?: ReplayDivergence
  /** The test's end when the rerun was launched, on the runner's clock: only an attempt starting after it is the rerun's. */
  after?: number
}

/** The outcome of the rerun's attempt once it has ended passed or failed; undefined while it runs, or for an attempt from before the launch. */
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
  return { status: state, finishedAt: node.end }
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
    current.strict === outcome.strict &&
    current.divergence?.message === outcome.divergence?.message
  ) {
    return undefined
  }
  return {
    ...baseline,
    rerunOutcomes: { ...baseline.rerunOutcomes, [kind]: outcome }
  }
}

/** The baseline marked with the kind of rerun just launched against it (`networkReplayed`, `networkReplayStrict`);
 *  undefined when it is already marked so. */
export function withReplayKind(
  baseline: PreservedAttempt,
  replayed: boolean,
  strict: boolean
): PreservedAttempt | undefined {
  const replayStrict = replayed && strict
  if (
    baseline.networkReplayed === replayed &&
    (baseline.networkReplayStrict === true) === replayStrict
  ) {
    return undefined
  }
  const { networkReplayStrict: _previous, ...rest } = baseline
  return {
    ...rest,
    networkReplayed: replayed,
    ...(replayStrict ? { networkReplayStrict: true } : {})
  }
}

/** Which rerun's ending is recorded as an outcome, and of which kind. */
export class RerunTracker {
  #rerun: TrackedRerun | undefined

  /** Tracks the run being launched. A plain run (`replayed` undefined), a test with no baseline, or a test still running tracks none: a stopped attempt's ending cannot be told from the rerun's own. */
  track(
    uid: string,
    replayed: boolean | undefined,
    node: TimeWindowNode | undefined,
    hasBaseline: boolean,
    strict = false
  ): void {
    const running = node?.start !== undefined && node.end === undefined
    this.#rerun =
      replayed !== undefined && hasBaseline && !running
        ? {
            uid,
            replayed,
            after: node?.end,
            ...(replayed && strict ? { strict: true } : {})
          }
        : undefined
  }

  /** A strict replay's worker reported where it left its recording. Kept only while the rerun's own test runs, so a
   *  hook or another test of the same process cannot speak for it; the first report stands. Nothing changes on a
   *  baseline until the rerun ends, so this returns none. */
  diverged(
    data: unknown,
    nodes: ReadonlyMap<string, TimeWindowNode>
  ): undefined {
    const rerun = this.#rerun
    const node = rerun && nodes.get(rerun.uid)
    const running =
      node?.start !== undefined &&
      node.end === undefined &&
      (rerun?.after === undefined || node.start > rerun.after)
    if (
      rerun?.strict &&
      !rerun.divergence &&
      running &&
      isReplayDivergence(data)
    ) {
      rerun.divergence = data
    }
    return undefined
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
    nodes: ReadonlyMap<string, TimeWindowNode>
  ): PreservedAttempt | undefined {
    const rerun = this.#rerun
    const baseline = rerun && baselines.get(rerun.uid)
    const node = rerun && nodes.get(rerun.uid)
    if (!rerun || !baseline || !node) {
      return undefined
    }
    const outcome = finishedOutcome(node, deriveState(node, nodes), rerun.after)
    return (
      outcome &&
      withOutcome(baseline, rerun.replayed, {
        ...outcome,
        ...(rerun.strict ? { strict: true } : {}),
        ...(rerun.divergence ? { divergence: rerun.divergence } : {})
      })
    )
  }
}
