/**
 * In-memory baseline store for "Preserve & Rerun". Tees worker WS frames
 * into an accumulator, then time-window-filters per test/suite on demand.
 */
import logger from '@wdio/logger'
import {
  isPageResource,
  isResourceReRead,
  networkRequestOverlaps,
  WS_SCOPE,
  besideWorkersOf,
  noteWorker,
  replaceCommandIndex,
  workerOf,
  type ActionSnapshot,
  type Metadata
} from '@wdio/devtools-shared'
import { opensPage } from '@wdio/devtools-trace/replayed-page'

import type {
  ActiveRun,
  CommandLogLike,
  NetworkRequestLike,
  NodeError,
  NodeState,
  PreservedAttempt,
  PreservedStep,
  TimeWindowNode
} from './baseline/types.js'
import {
  browserNameOf,
  deriveState,
  subtreeOf,
  freshRun,
  lastRowError,
  nodeLabels,
  orderEventsWithin,
  toMs,
  pickMin,
  pickMax,
  waitsToRun,
  withValidNativeSource
} from './baseline/utils.js'
import {
  commandsForNode,
  previousAttemptCommands
} from './baseline/command-attribution.js'
import { RerunOwners } from './baseline/rerun-owners.js'
import { RerunTracker, withReplayKind } from './baseline/rerun-outcome.js'
import { SuiteParts } from './baseline/suite-parts.js'

export type { PreservedAttempt, PreservedStep } from './baseline/types.js'

const log = logger('@wdio/devtools-baseline')

/** Append a wire payload that should be a list. A scope arriving as anything
 *  else is a malformed frame, not a reason to throw inside the message loop. */
function appendArray<T>(target: T[], data: unknown): void {
  if (Array.isArray(data)) {
    target.push(...(data as T[]))
  }
}

class BaselineStore {
  /** Which rerun this run's tests now belong to. */
  readonly owners = new RerunOwners()
  #activeRun: ActiveRun = freshRun()
  /** Each worker's last metadata: parallel ones can run different browsers. */
  #metadataOf = new Map<number | undefined, Metadata>()
  #baselines = new Map<string, PreservedAttempt>()
  #pagesBefore = new Map<string, ActiveRun['mutations']>()
  #reruns = new RerunTracker()
  #suiteParts = new SuiteParts()

  resetActiveRun() {
    log.debug('resetting activeRun')
    this.#activeRun = freshRun()
    this.#metadataOf.clear()
    this.#suiteParts.clear()
    this.owners.clear()
  }

  /** Returns the baseline whose rerun outcome this event recorded, for the dashboards to be told. */
  recordEvent(
    scope: string,
    data: unknown,
    worker?: number
  ): PreservedAttempt | undefined {
    if (!data) {
      return undefined
    }
    if (scope === 'suites') {
      this.#ingestSuites(data, worker)
      return this.#recordRerunOutcome()
    }
    if (scope === WS_SCOPE.replayReport) {
      return this.#reruns.reported(data, this.#activeRun.nodes)
        ? this.#recordRerunOutcome()
        : undefined
    }
    if (scope === 'metadata') {
      this.#metadataOf.set(worker, data as Metadata)
    }
    this.#recordStream(scope, data)
    // An adapter can send a test's failed row after the test's end.
    return scope === 'commands' && this.#reruns.unexplained
      ? this.#recordRerunOutcome()
      : undefined
  }

  #recordStream(scope: string, data: unknown) {
    switch (scope) {
      case 'commands':
        appendArray(this.#activeRun.commands, data)
        return
      case 'replaceCommand': {
        // A command is sent first, then re-sent with late-attached fields
        // (e.g. a per-command screenshot). Apply the replacement so preserved
        // baselines carry those fields instead of the initial bare command.
        const payload = data as {
          oldTimestamp?: number
          command?: CommandLogLike
        }
        if (payload?.command) {
          this.#replaceCommand(payload.oldTimestamp, payload.command)
        }
        return
      }
      case 'consoleLogs':
        appendArray(this.#activeRun.consoleLogs, data)
        return
      case 'networkRequests':
        if (Array.isArray(data)) {
          this.#mergeNetwork(data as NetworkRequestLike[])
        }
        return
      case 'mutations':
        appendArray(this.#activeRun.mutations, data)
        return
      case 'orderEvents':
        appendArray(this.#activeRun.orderEvents, data)
        return
      case 'sources':
        Object.assign(this.#activeRun.sources, data as Record<string, string>)
        return
      case 'metadata':
        // Last one wins, mirroring the exporter: a run that replaces its
        // session carries the latest session's identity.
        this.#activeRun.metadata = data as Metadata
        return
      case 'logs':
        appendArray(this.#activeRun.traceLogs, data)
        return
      case 'actionSnapshots':
      case 'screencastFrames':
      case 'pageResources':
      case 'resourceReReads':
        this.#recordTraceStream(scope, data)
        return
    }
  }

  /** The run accumulated so far. Read-only by contract — the trace exporter
   *  reads it; nothing outside this class writes to it. */
  activeRun(): Readonly<ActiveRun> {
    return this.#activeRun
  }

  #replaceCommand(oldTimestamp: number | undefined, command: CommandLogLike) {
    const cmds = this.#activeRun.commands
    const idx = replaceCommandIndex(cmds, oldTimestamp, command)
    if (idx === -1) {
      cmds.push(command)
    } else {
      cmds[idx] = command
    }
  }

  /** Streams only a trace archive reads: an adapter exporting through here sends what the JS adapters hand their exporter in-process. */
  #recordTraceStream(
    scope:
      | 'actionSnapshots'
      | 'screencastFrames'
      | 'pageResources'
      | 'resourceReReads',
    data: unknown
  ) {
    if (scope === 'pageResources') {
      this.#mergePageResources(data)
      return
    }
    if (scope === 'resourceReReads') {
      // Untrusted wire data: a malformed read is dropped rather than reach the trace writer.
      appendArray(
        this.#activeRun.resourceReReads,
        Array.isArray(data) ? data.filter(isResourceReRead) : undefined
      )
      return
    }
    if (scope === 'actionSnapshots') {
      appendArray(
        this.#activeRun.actionSnapshots,
        Array.isArray(data)
          ? data
              .filter(
                (s): s is ActionSnapshot => typeof s === 'object' && s !== null
              )
              .map(withValidNativeSource)
          : undefined
      )
      return
    }
    // Frames arrive in batches: a run's buffer can reach the recorder's cap, and one message carrying all of it would sit near the socket's payload limit.
    appendArray<unknown>(this.#activeRun[scope], data)
  }

  /** One per URL: every document re-reads what it used, and the bytes are the same. */
  #mergePageResources(data: unknown) {
    if (!Array.isArray(data)) {
      return
    }
    const stored = this.#activeRun.pageResources
    const urls = new Set(stored.map((r) => r.url))
    for (const resource of data.filter(isPageResource)) {
      if (!urls.has(resource.url)) {
        urls.add(resource.url)
        stored.push(resource)
      }
    }
  }

  #mergeNetwork(incoming: NetworkRequestLike[]) {
    const byId = new Map<string, number>()
    this.#activeRun.networkRequests.forEach((r, i) => {
      if (r?.id) {
        byId.set(String(r.id), i)
      }
    })
    for (const req of incoming) {
      if (!req?.id) {
        this.#activeRun.networkRequests.push(req)
        continue
      }
      const idx = byId.get(String(req.id))
      if (idx === undefined) {
        byId.set(String(req.id), this.#activeRun.networkRequests.length)
        this.#activeRun.networkRequests.push(req)
      } else {
        this.#activeRun.networkRequests[idx] = req
      }
    }
  }

  #ingestSuites(payload: unknown, worker?: number) {
    const chunks = Array.isArray(payload) ? payload : [payload]
    for (const chunk of chunks) {
      if (!chunk || typeof chunk !== 'object') {
        continue
      }
      for (const suite of Object.values(chunk as Record<string, unknown>)) {
        this.#walkSuite(suite, worker)
      }
    }
  }

  #walkSuite(node: unknown, worker?: number) {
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
      this.#walkTest(t, childUids, worker)
    }
    const subSuites = Array.isArray(n.suites) ? (n.suites as unknown[]) : []
    for (const s of subSuites) {
      const subUid = (s as Record<string, unknown>)?.uid
      if (typeof subUid === 'string') {
        childUids.push(subUid)
      }
      this.#walkSuite(s, worker)
    }
    this.#updateNode(uid, 'suite', n, childUids, worker)
  }

  #walkTest(node: unknown, parentChildUids: string[], worker?: number) {
    if (!node || typeof node !== 'object') {
      return
    }
    const n = node as Record<string, unknown>
    const uid = typeof n.uid === 'string' ? n.uid : undefined
    if (!uid) {
      return
    }
    parentChildUids.push(uid)
    this.#updateNode(uid, 'test', n, [], worker)
  }

  #previousAttemptCommands(previous: TimeWindowNode): Set<CommandLogLike> {
    if (previous.start === undefined || previous.end === undefined) {
      return new Set()
    }
    return previousAttemptCommands(
      previous,
      this.#activeRun.nodes,
      this.#activeRun.commands,
      { start: previous.start, end: previous.end }
    )
  }

  #updateNode(
    uid: string,
    kind: 'suite' | 'test',
    n: Record<string, unknown>,
    childUids: string[],
    worker?: number
  ) {
    const existing = this.#activeRun.nodes.get(uid)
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
    // changes within one run) are left intact. By tag and by the previous
    // attempt's window, since an adapter's tag is not always the row's uid.
    // A Cucumber scenario is a suite whose actions are tagged with it; retried, it starts over without having ended.
    const retries = typeof n.retries === 'number' ? n.retries : undefined
    const isRetry =
      kind === 'suite' &&
      existing !== undefined &&
      (retries ?? 0) > (existing.retries ?? 0)
    if ((isNewRun && !waitsToRun(existing)) || isRetry) {
      const stale =
        kind === 'test'
          ? this.#previousAttemptCommands(existing)
          : new Set<CommandLogLike>()
      this.#activeRun.commands = this.#activeRun.commands.filter(
        (c) => c.testUid !== uid && !stale.has(c)
      )
    }

    // A step reported before its turn (Nightwatch's Cucumber) starts when it runs, not when it was listed.
    const nextStart =
      isNewRun || existing?.state === 'pending'
        ? (incomingStart ?? existing?.start)
        : pickMin(existing?.start, incomingStart)
    const nextEnd = isNewRun ? incomingEnd : pickMax(existing?.end, incomingEnd)
    const nextState = isNewRun
      ? (n.state as NodeState | undefined)
      : ((n.state as NodeState | undefined) ?? existing?.state)
    const nextError = isNewRun
      ? (n.error as NodeError | undefined)
      : ((n.error as NodeError | undefined) ?? existing?.error)

    const parts =
      kind === 'suite'
        ? this.#suiteParts.add(uid, worker, childUids, isNewRun)
        : []

    const node: TimeWindowNode = {
      uid,
      kind,
      ...nodeLabels(n, existing),
      start: nextStart,
      end: nextEnd,
      // One worker's outcome is not the suite's; its tests say it.
      state: parts.length > 1 ? undefined : nextState,
      error: nextError,
      retries: retries ?? existing?.retries,
      // Kept once the node ends, so a later session does not relabel it.
      browserName:
        existing?.end !== undefined && !isNewRun
          ? existing.browserName
          : (browserNameOf(
              this.#metadataOf.get(worker) ?? this.#activeRun.metadata
            ) ?? existing?.browserName),
      childUids: [...new Set(parts.flat())]
    }
    // A test that ran no command is told from the other workers' by this alone.
    noteWorker([node], worker)
    this.#activeRun.nodes.set(uid, node)
  }

  #windowFor(uid: string): { start: number; end: number } | undefined {
    const node = this.#activeRun.nodes.get(uid)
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
        const child = this.#activeRun.nodes.get(childUid)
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
      const child = this.#activeRun.nodes.get(childUid)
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
      const child = this.#activeRun.nodes.get(childUid)
      if (child) {
        this.#collectStepsRecursive(child, steps)
      }
    }
  }

  #buildTestSnapshot(
    node: TimeWindowNode,
    commands: readonly CommandLogLike[]
  ): PreservedAttempt['test'] {
    const state = deriveState(node, this.#activeRun.nodes)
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
      state,
      error:
        this.#deriveError(node) ??
        (state === 'failed' ? lastRowError(commands) : undefined)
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

  snapshot(uid: string, scope: 'test' | 'suite'): PreservedAttempt | undefined {
    const node = this.#activeRun.nodes.get(uid)
    if (!node) {
      return undefined
    }
    const nodeWindow = this.#windowFor(uid)
    const commands = commandsForNode(
      node,
      this.#activeRun.nodes,
      this.#activeRun.commands,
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
    const own = besideWorkersOf(
      commands,
      subtreeOf(node, this.#activeRun.nodes)
    )
    const steps: PreservedStep[] = []
    this.#collectStepsRecursive(node, steps)
    return {
      testUid: uid,
      scope,
      capturedAt: Date.now(),
      window,
      test: this.#buildTestSnapshot(node, commands),
      steps: steps.length > 0 ? steps : undefined,
      commands,
      consoleLogs: this.#activeRun.consoleLogs.filter(
        (c) => own(c) && inWindow(c.timestamp)
      ),
      networkRequests: this.#activeRun.networkRequests.filter(
        (r) => own(r) && networkRequestOverlaps(r, window)
      ),
      mutations: this.#activeRun.mutations.filter(
        (m) => own(m) && inWindow(m.timestamp)
      ),
      ...orderEventsWithin(this.#activeRun.orderEvents.filter(own), inWindow),
      sources: { ...this.#activeRun.sources },
      browserName: node.browserName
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

  preserve(uid: string, scope: 'test' | 'suite'): PreservedAttempt | undefined {
    const attempt = this.snapshot(uid, scope)
    if (!attempt) {
      log.warn(`preserve: no data captured for uid=${uid}`)
      return undefined
    }
    if (attempt.commands.length === 0) {
      log.warn(`preserve: empty command window for uid=${uid}`)
      return undefined
    }
    this.#baselines.set(uid, attempt)
    this.#pagesBefore.set(uid, this.#pageBefore(attempt))
    this.#reruns.forget(uid)
    log.info(
      `preserve: stored baseline for uid=${uid} (${attempt.commands.length} commands)`
    )
    return attempt
  }

  /** What built the page an attempt started on: a test may continue on one an earlier test opened. */
  #pageBefore({ commands, window }: PreservedAttempt): ActiveRun['mutations'] {
    const own = besideWorkersOf(commands)
    const before = this.#activeRun.mutations.filter(
      (m) => own(m) && m.timestamp < window.start
    )
    // Each worker's own last document: the tests of a suite may run on several.
    const opened = new Map(
      before.flatMap((m, i) =>
        opensPage(m) ? [[workerOf(m), i] as const] : []
      )
    )
    return before.filter((m, i) => i >= (opened.get(workerOf(m)) ?? Infinity))
  }

  /** The page changes from before a preserved attempt that its own ones go on from. */
  pageBefore(uid: string): ActiveRun['mutations'] {
    return this.#pagesBefore.get(uid) ?? []
  }

  clear(uid: string): boolean {
    this.#pagesBefore.delete(uid)
    return this.#baselines.delete(uid)
  }

  clearAll(): string[] {
    const uids = Array.from(this.#baselines.keys())
    this.#baselines.clear()
    this.#pagesBefore.clear()
    this.#reruns.forget()
    return uids
  }

  get(uid: string): PreservedAttempt | undefined {
    return this.#baselines.get(uid)
  }

  /** Records whether the rerun compared with this baseline replayed its network; undefined when none is preserved or nothing changed. A fresh baseline has no kind yet, so its first rerun, live or replayed, is recorded: Preserve & Rerun reads it. */
  setNetworkReplayed(
    uid: string,
    replayed: boolean
  ): PreservedAttempt | undefined {
    const baseline = this.#baselines.get(uid)
    const marked = baseline && withReplayKind(baseline, replayed)
    if (marked) {
      this.#baselines.set(uid, marked)
    }
    return marked
  }

  /** Tracks the run being launched, so its end is recorded as an outcome of its kind (`RerunTracker.track`). */
  trackRerun(uid: string, replayed: boolean | undefined) {
    const node = this.#activeRun.nodes.get(uid)
    this.#reruns.track(uid, replayed, node, this.#baselines.has(uid))
  }

  /** A run the dashboard did not launch: none of its endings is a rerun's. */
  untrackRerun(): void {
    this.#reruns.forget()
  }

  #recordRerunOutcome(): PreservedAttempt | undefined {
    const updated = this.#reruns.record(
      this.#baselines,
      this.#activeRun.nodes,
      (uid) => this.snapshot(uid, 'test')?.test.error
    )
    if (updated) {
      this.#baselines.set(updated.testUid, updated)
    }
    return updated
  }

  getPair(uid: string, scope: 'test' | 'suite' = 'test') {
    const baseline = this.#baselines.get(uid)
    const latest = baseline
      ? this.snapshot(uid, baseline.scope)
      : this.snapshot(uid, scope)
    return { baseline, latest }
  }
}

export const baselineStore = new BaselineStore()
