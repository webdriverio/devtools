/**
 * In-memory baseline store for "Preserve & Rerun". Tees worker WS frames
 * into an accumulator, then time-window-filters per test/suite on demand.
 */
import logger from '@wdio/logger'
import { networkRequestOverlaps, WS_SCOPE } from '@wdio/devtools-shared'

import type {
  ActiveRun,
  CommandLogLike,
  NodeError,
  NodeState,
  PreservedAttempt,
  PreservedStep,
  SessionStreams,
  TimeWindowNode
} from './baseline/types.js'
import {
  browserNameOf,
  deriveState,
  freshStreams,
  orderEventsWithin,
  toMs,
  pickMin,
  pickMax
} from './baseline/utils.js'
import { recordStream } from './baseline/session-streams.js'
import {
  commandsForNode,
  previousAttemptCommands
} from './baseline/command-attribution.js'
import { RerunTracker, withReplayKind } from './baseline/rerun-outcome.js'

export type { PreservedAttempt, PreservedStep } from './baseline/types.js'

const log = logger('@wdio/devtools-baseline')

class BaselineStore {
  #nodes = new Map<string, TimeWindowNode>()
  #startedAt = Date.now()
  /** By the frames' session id; `undefined` holds a run's untagged frames. */
  #sessions = new Map<string | undefined, SessionStreams>()
  #baselines = new Map<string, PreservedAttempt>()
  #reruns = new RerunTracker()

  resetActiveRun() {
    log.debug('resetting activeRun')
    this.#nodes = new Map()
    this.#startedAt = Date.now()
    this.#sessions = new Map()
  }

  /** Returns the baseline whose rerun outcome this event recorded, for the dashboards to be told. */
  recordEvent(
    scope: string,
    data: unknown,
    sessionId?: string
  ): PreservedAttempt | undefined {
    if (!data) {
      return undefined
    }
    if (scope === 'suites') {
      this.#ingestSuites(data)
      return this.#recordRerunOutcome()
    }
    if (scope === WS_SCOPE.replayStrict) {
      this.#reruns.reported(data, this.#nodes)
      return undefined
    }
    recordStream(this.#streamsFor(sessionId), scope, data)
    return undefined
  }

  #streamsFor(sessionId: string | undefined): SessionStreams {
    let streams = this.#sessions.get(sessionId)
    if (!streams) {
      streams = freshStreams()
      this.#sessions.set(sessionId, streams)
    }
    return streams
  }

  #streams(sessionId: string | undefined): SessionStreams {
    return this.#sessions.get(sessionId) ?? freshStreams()
  }

  /** One session's run so far, the untagged frames when none is named. Read-only by contract — the trace exporter
   *  reads it; nothing outside this class writes to it. */
  activeRun(sessionId?: string): Readonly<ActiveRun> {
    return {
      ...this.#streams(sessionId),
      nodes: this.#nodes,
      startedAt: this.#startedAt
    }
  }

  #ingestSuites(payload: unknown) {
    const chunks = Array.isArray(payload) ? payload : [payload]
    for (const chunk of chunks) {
      if (!chunk || typeof chunk !== 'object') {
        continue
      }
      for (const suite of Object.values(chunk as Record<string, unknown>)) {
        this.#walkSuite(suite)
      }
    }
  }

  #walkSuite(node: unknown) {
    if (!node || typeof node !== 'object') {
      return
    }
    const n = node as Record<string, unknown>
    const uid = typeof n.uid === 'string' ? n.uid : undefined
    if (!uid) {
      return
    }
    const childUids: string[] = []
    const tests = Array.isArray(n.tests) ? (n.tests as unknown[]) : []
    for (const t of tests) {
      this.#walkTest(t, childUids)
    }
    const subSuites = Array.isArray(n.suites) ? (n.suites as unknown[]) : []
    for (const s of subSuites) {
      const subUid = (s as Record<string, unknown>)?.uid
      if (typeof subUid === 'string') {
        childUids.push(subUid)
      }
      this.#walkSuite(s)
    }
    this.#updateNode(uid, 'suite', n, childUids)
  }

  #walkTest(node: unknown, parentChildUids: string[]) {
    if (!node || typeof node !== 'object') {
      return
    }
    const n = node as Record<string, unknown>
    const uid = typeof n.uid === 'string' ? n.uid : undefined
    if (!uid) {
      return
    }
    parentChildUids.push(uid)
    this.#updateNode(uid, 'test', n, [])
  }

  /** By tag and by the previous attempt's window, since an adapter's tag is not always the row's uid. */
  #dropPreviousAttempt(uid: string, previous: TimeWindowNode): void {
    const { start, end } = previous
    for (const streams of this.#sessions.values()) {
      const stale =
        start === undefined || end === undefined
          ? new Set<CommandLogLike>()
          : previousAttemptCommands(previous, this.#nodes, streams.commands, {
              start,
              end
            })
      streams.commands = streams.commands.filter(
        (c) => c.testUid !== uid && !stale.has(c)
      )
    }
  }

  #updateNode(
    uid: string,
    kind: 'suite' | 'test',
    n: Record<string, unknown>,
    childUids: string[]
  ) {
    const existing = this.#nodes.get(uid)
    const incomingStart = toMs(n.start)
    const incomingEnd = toMs(n.end)

    // A new run is detected when the incoming start is strictly after the
    // previous run's end. Without this, repeated reruns balloon the window.
    const isNewRun =
      existing?.end !== undefined &&
      incomingStart !== undefined &&
      incomingStart > existing.end

    // A test re-executing (rerun, or a framework retry of a failed test) starts
    // a new attempt. Drop its previous attempt's commands so a preserve keeps
    // only the latest run — other tests' commands (accumulated across session
    // changes within one run) are left intact.
    if (isNewRun && kind === 'test') {
      this.#dropPreviousAttempt(uid, existing)
    }

    const nextStart = isNewRun
      ? incomingStart
      : pickMin(existing?.start, incomingStart)
    const nextEnd = isNewRun ? incomingEnd : pickMax(existing?.end, incomingEnd)
    const nextState = isNewRun
      ? (n.state as NodeState | undefined)
      : ((n.state as NodeState | undefined) ?? existing?.state)
    const nextError = isNewRun
      ? (n.error as NodeError | undefined)
      : ((n.error as NodeError | undefined) ?? existing?.error)

    this.#nodes.set(uid, {
      uid,
      kind,
      title: typeof n.title === 'string' ? n.title : existing?.title,
      fullTitle:
        typeof n.fullTitle === 'string' ? n.fullTitle : existing?.fullTitle,
      file: typeof n.file === 'string' ? n.file : existing?.file,
      callSource:
        typeof n.callSource === 'string' ? n.callSource : existing?.callSource,
      start: nextStart,
      end: nextEnd,
      state: nextState,
      error: nextError,
      // Kept once the node ends, so a later session does not relabel it.
      browserName:
        existing?.end !== undefined && !isNewRun
          ? existing.browserName
          : (browserNameOf(this.#sessions.get(undefined)?.metadata) ??
            existing?.browserName),
      childUids: childUids.length > 0 ? childUids : (existing?.childUids ?? [])
    })
  }

  #windowFor(uid: string): { start: number; end: number } | undefined {
    const node = this.#nodes.get(uid)
    if (!node) {
      return undefined
    }
    let start = node.start ?? Number.POSITIVE_INFINITY
    let end = node.end ?? Date.now()
    const visit = (n: TimeWindowNode) => {
      if (n.start !== undefined && n.start < start) {
        start = n.start
      }
      const candidateEnd = n.end ?? Date.now()
      if (candidateEnd > end) {
        end = candidateEnd
      }
      for (const childUid of n.childUids) {
        const child = this.#nodes.get(childUid)
        if (child) {
          visit(child)
        }
      }
    }
    visit(node)
    if (!Number.isFinite(start)) {
      return undefined
    }
    return { start, end }
  }

  /** Falls back to the first failing descendant's error so suite snapshots
   *  carry the assertion text. */
  #deriveError(node: TimeWindowNode): NodeError | undefined {
    if (node.error?.message) {
      return node.error
    }
    for (const childUid of node.childUids) {
      const child = this.#nodes.get(childUid)
      if (!child) {
        continue
      }
      const childError = this.#deriveError(child)
      if (childError?.message) {
        return childError
      }
    }
    return node.error
  }

  #collectStepsRecursive(node: TimeWindowNode, steps: PreservedStep[]): void {
    if (node.kind === 'test') {
      steps.push({
        uid: node.uid,
        title: node.title,
        fullTitle: node.fullTitle,
        start: node.start,
        end: node.end,
        state: node.state,
        error: node.error
      })
    }
    for (const childUid of node.childUids) {
      const child = this.#nodes.get(childUid)
      if (child) {
        this.#collectStepsRecursive(child, steps)
      }
    }
  }

  #buildTestSnapshot(node: TimeWindowNode): PreservedAttempt['test'] {
    return {
      title: node.title,
      fullTitle: node.fullTitle,
      file: node.file,
      callSource: node.callSource,
      start: node.start,
      end: node.end,
      duration:
        node.start !== undefined && node.end !== undefined
          ? node.end - node.start
          : undefined,
      state: deriveState(node, this.#nodes),
      error: this.#deriveError(node)
    }
  }

  /** Tight [min,max] window from a command set's timestamps. */
  #spanOf(
    commands: CommandLogLike[]
  ): { start: number; end: number } | undefined {
    const ts = commands
      .map((c) => c.timestamp)
      .filter((t): t is number => t !== undefined)
    if (ts.length === 0) {
      return undefined
    }
    return { start: Math.min(...ts), end: Math.max(...ts) }
  }

  /** One session's frames for the node; the untagged frames when `sessionId` is omitted. */
  snapshot(
    uid: string,
    scope: 'test' | 'suite',
    sessionId?: string
  ): PreservedAttempt | undefined {
    const node = this.#nodes.get(uid)
    if (!node) {
      return undefined
    }
    const streams = this.#streams(sessionId)
    const nodeWindow = this.#windowFor(uid)
    const commands = commandsForNode(
      node,
      this.#nodes,
      streams.commands,
      nodeWindow
    )

    // Window for the non-uid streams: the matched commands' span, expanded by
    // the node window only when they overlap (a stale node window from a
    // previous run must not pull in unrelated events).
    const window = this.#resolveWindow(this.#spanOf(commands), nodeWindow)
    if (!window) {
      return undefined
    }
    const inWindow = (t: number | undefined) =>
      t !== undefined && t >= window.start && t <= window.end
    const steps: PreservedStep[] = []
    this.#collectStepsRecursive(node, steps)
    return {
      testUid: uid,
      scope,
      capturedAt: Date.now(),
      window,
      test: this.#buildTestSnapshot(node),
      steps: steps.length > 0 ? steps : undefined,
      commands,
      consoleLogs: streams.consoleLogs.filter((c) => inWindow(c.timestamp)),
      networkRequests: streams.networkRequests.filter((r) =>
        networkRequestOverlaps(r, window)
      ),
      mutations: streams.mutations.filter((m) => inWindow(m.timestamp)),
      ...orderEventsWithin(streams.orderEvents, inWindow),
      sources: { ...streams.sources },
      ...(sessionId === undefined
        ? { browserName: node.browserName }
        : { browserName: browserNameOf(streams.metadata), sessionId })
    }
  }

  /** Window for the non-uid event streams: the command span, expanded by the
   *  node window only when the two overlap (same run). A disjoint node window
   *  is stale — ignore it so the snapshot tracks the run the commands came from. */
  #resolveWindow(
    commandSpan: { start: number; end: number } | undefined,
    nodeWindow: { start: number; end: number } | undefined
  ): { start: number; end: number } | undefined {
    if (!commandSpan) {
      return nodeWindow
    }
    if (!nodeWindow) {
      return commandSpan
    }
    const overlap =
      nodeWindow.start <= commandSpan.end && nodeWindow.end >= commandSpan.start
    if (!overlap) {
      return commandSpan
    }
    return {
      start: Math.min(commandSpan.start, nodeWindow.start),
      end: Math.max(commandSpan.end, nodeWindow.end)
    }
  }

  preserve(
    uid: string,
    scope: 'test' | 'suite',
    sessionId?: string
  ): PreservedAttempt | undefined {
    const attempt = this.snapshot(uid, scope, sessionId)
    if (!attempt) {
      log.warn(`preserve: no data captured for uid=${uid}`)
      return undefined
    }
    if (attempt.commands.length === 0) {
      log.warn(`preserve: empty command window for uid=${uid}`)
      return undefined
    }
    this.#baselines.set(uid, attempt)
    this.#reruns.forget(uid)
    log.info(
      `preserve: stored baseline for uid=${uid} (${attempt.commands.length} commands)`
    )
    return attempt
  }

  clear(uid: string): boolean {
    return this.#baselines.delete(uid)
  }

  clearAll(): string[] {
    const uids = Array.from(this.#baselines.keys())
    this.#baselines.clear()
    this.#reruns.forget()
    return uids
  }

  get(uid: string): PreservedAttempt | undefined {
    return this.#baselines.get(uid)
  }

  /** Records whether the rerun compared with this baseline replayed its network, and strictly (`networkReplayStrict`); undefined when none is preserved or nothing changed. A fresh baseline has no kind yet, so its first rerun, live or replayed, is recorded: Preserve & Rerun reads it. */
  setNetworkReplayed(
    uid: string,
    replayed: boolean,
    strict = false
  ): PreservedAttempt | undefined {
    const baseline = this.#baselines.get(uid)
    const marked = baseline && withReplayKind(baseline, replayed, strict)
    if (marked) {
      this.#baselines.set(uid, marked)
    }
    return marked
  }

  /** Tracks the run being launched, so its end is recorded as an outcome of its kind (`RerunTracker.track`). */
  trackRerun(uid: string, replayed: boolean | undefined, strict = false) {
    const node = this.#nodes.get(uid)
    this.#reruns.track(uid, replayed, node, this.#baselines.has(uid), strict)
  }

  /** A run the dashboard did not launch: none of its endings is a rerun's. */
  untrackRerun(): void {
    this.#reruns.forget()
  }

  #recordRerunOutcome(): PreservedAttempt | undefined {
    const updated = this.#reruns.record(this.#baselines, this.#nodes)
    if (updated) {
      this.#baselines.set(updated.testUid, updated)
    }
    return updated
  }

  getPair(uid: string, scope: 'test' | 'suite' = 'test') {
    const baseline = this.#baselines.get(uid)
    const latest = baseline
      ? this.snapshot(
          uid,
          baseline.scope,
          this.#currentSessionOf(baseline.sessionId)
        )
      : this.snapshot(uid, scope)
    return { baseline, latest }
  }

  /** A rerun's instance reports under a new session id, so follow the instance to the session of it that reported last. */
  #currentSessionOf(sessionId: string | undefined): string | undefined {
    const instance = this.#sessions.get(sessionId)?.metadata?.instanceName
    if (!instance) {
      return sessionId
    }
    let current = sessionId
    for (const [key, streams] of this.#sessions) {
      if (streams.metadata?.instanceName === instance) {
        current = key
      }
    }
    return current
  }
}

export const baselineStore = new BaselineStore()
