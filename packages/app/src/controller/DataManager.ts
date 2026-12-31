import { ContextProvider, type Context, type ContextType } from '@lit/context'
import type { ReactiveController, ReactiveControllerHost } from 'lit'
import type {
  ConsoleLog,
  Metadata,
  CommandLog,
  NetworkRequest,
  TraceLog,
  PreservedAttempt,
  TracePlayerData,
  WsPayloadFor
} from '@wdio/devtools-shared'

import {
  mutationContext,
  logContext,
  consoleLogContext,
  networkRequestContext,
  metadataContext,
  metadataBySessionContext,
  commandContext,
  sourceContext,
  suiteContext,
  runPlanContext,
  hasConnectionContext,
  baselineContext,
  selectedTestUidContext,
  framesContext,
  actionGroupsContext,
  transcriptContext,
  playerArchiveContext,
  recordingsContext,
  type Recording
} from './context.js'
import { BASELINE_WS_SCOPE, noteWorker, WS_SCOPE } from '@wdio/devtools-shared'
import {
  FILE_SAVED_EVENT,
  HOSTED_PLAYER,
  SEVERAL_STARTED_EVENT
} from './constants.js'
import { cacheTrace, readCachedTrace } from './trace-cache.js'
import { archivedResources } from '../components/browser/archived-resources.js'
import { readTraceArchive, type TraceArchiveClient } from './trace-archive.js'
import { PlayerTraceLoads } from './player-trace.js'
import { openLegacyTrace } from './legacy-trace.js'
import { probeServedTraces } from './trace-serve.js'
import type { TraceSource } from '../utils/trace-sources.js'
import { RUN_ALL_UID } from '../components/sidebar/constants.js'
import {
  recordedBeside,
  rerunScope,
  rowsBeside,
  type RerunScope
} from './rerun-rows.js'
import { rerunState } from './rerunState.js'
import type { SuiteStatsFragment, SocketMessage } from './types.js'
import {
  canonicalizeUids,
  mergeSuite,
  noteTestWorkers,
  rootSuitesOf,
  suiteMapOf
} from './suite-merge.js'
import {
  markAllRunning,
  markSpecificRunning,
  markRunningAsStopped
} from './mark-running.js'
import { RetryWatch } from './retry-watch.js'
import { shouldResetForNewRun } from './run-detection.js'
import {
  mergeNetworkRequests,
  replaceCommand,
  mergeSessionMetadata
} from './contextUpdates.js'
import { MessageBatch } from './message-batch.js'

type ClearExecution = WsPayloadFor<'clearExecutionData'>

export class DataManagerController implements ReactiveController {
  #ws?: WebSocket
  #host: ReactiveControllerHost & HTMLElement
  #lastSeenRunTimestamp = 0
  /** The test being rerun, or everything a run of several is about. */
  #activeRerunUids?: ReadonlySet<string>
  /** That run is of several, which clears their rows once, as it starts. */
  #severalRerun = false
  readonly #retries = new RetryWatch()
  /** Most-recently-seen browser sessionId — target for metadata messages
   *  that arrive without their own sessionId (e.g. url updates). */
  #currentSessionId?: string

  mutationsContextProvider: ContextProvider<typeof mutationContext>
  logsContextProvider: ContextProvider<typeof logContext>
  consoleLogsContextProvider: ContextProvider<typeof consoleLogContext>
  networkRequestsContextProvider: ContextProvider<typeof networkRequestContext>
  metadataContextProvider: ContextProvider<typeof metadataContext>
  metadataBySessionContextProvider: ContextProvider<
    typeof metadataBySessionContext
  >
  commandsContextProvider: ContextProvider<typeof commandContext>
  sourcesContextProvider: ContextProvider<typeof sourceContext>
  suitesContextProvider: ContextProvider<typeof suiteContext>
  runPlanContextProvider: ContextProvider<typeof runPlanContext>
  hasConnectionProvider: ContextProvider<typeof hasConnectionContext>
  baselineContextProvider: ContextProvider<typeof baselineContext>
  selectedTestUidContextProvider: ContextProvider<typeof selectedTestUidContext>
  framesContextProvider: ContextProvider<typeof framesContext>
  actionGroupsContextProvider: ContextProvider<typeof actionGroupsContext>
  transcriptContextProvider: ContextProvider<typeof transcriptContext>
  playerArchiveContextProvider: ContextProvider<typeof playerArchiveContext>
  recordingsContextProvider: ContextProvider<typeof recordingsContext>

  readonly #messages = new MessageBatch<MessageEvent>((event) =>
    this.#handleSocketMessage(event)
  )
  #playerMode = false
  /** The page does not know yet what it will show: a served trace, or a live run. */
  connecting = !HOSTED_PLAYER
  readonly #playerLoads: PlayerTraceLoads
  /** Opens the zips `show-trace` lists; without it, a served run is never probed. */
  onServedRun?: (sources: TraceSource[]) => void

  constructor(
    host: ReactiveControllerHost & HTMLElement,
    playerLoads = new PlayerTraceLoads()
  ) {
    ;(this.#host = host).addController(this)
    this.#playerLoads = playerLoads
    this.mutationsContextProvider = this.#provide(mutationContext, [])
    this.logsContextProvider = this.#provide(logContext, [])
    this.consoleLogsContextProvider = this.#provide(consoleLogContext, [])
    this.networkRequestsContextProvider = this.#provide(
      networkRequestContext,
      []
    )
    this.metadataContextProvider = this.#provide(metadataContext)
    this.metadataBySessionContextProvider = this.#provide(
      metadataBySessionContext,
      {}
    )
    this.commandsContextProvider = this.#provide(commandContext, [])
    this.sourcesContextProvider = this.#provide(sourceContext)
    this.suitesContextProvider = this.#provide(suiteContext)
    this.runPlanContextProvider = this.#provide(runPlanContext)
    this.hasConnectionProvider = this.#provide(hasConnectionContext, false)
    this.baselineContextProvider = this.#provide(
      baselineContext,
      new Map<string, PreservedAttempt>()
    )
    this.selectedTestUidContextProvider = this.#provide(selectedTestUidContext)
    this.framesContextProvider = this.#provide(framesContext, [])
    this.recordingsContextProvider = this.#provide(recordingsContext, [])
    this.actionGroupsContextProvider = this.#provide(
      actionGroupsContext,
      undefined
    )
    this.transcriptContextProvider = this.#provide(transcriptContext, undefined)
    this.playerArchiveContextProvider = this.#provide(
      playerArchiveContext,
      undefined
    )
  }

  #provide<T extends Context<unknown, unknown>>(
    context: T,
    initialValue?: ContextType<T>
  ): ContextProvider<T> {
    return new ContextProvider(this.#host, { context, initialValue })
  }

  get playerMode() {
    return this.#playerMode
  }

  setSelectedTestUid(uid: string | undefined) {
    this.selectedTestUidContextProvider.setValue(uid)
  }

  #handleBaselineSaved(testUid: string, attempt: PreservedAttempt) {
    const previous = this.baselineContextProvider.value?.get(testUid)
    const next = new Map(this.baselineContextProvider.value || new Map())
    next.set(testUid, attempt)
    this.baselineContextProvider.setValue(next)
    // Select a newly preserved test so Compare finds the pair; a rerun updating the same baseline leaves the selection alone.
    if (previous?.capturedAt !== attempt.capturedAt) {
      this.selectedTestUidContextProvider.setValue(testUid)
    }
  }

  #handleBaselineCleared(testUid: string) {
    const next = new Map(this.baselineContextProvider.value || new Map())
    next.delete(testUid)
    this.baselineContextProvider.setValue(next)
  }

  get hasConnection() {
    return this.hasConnectionProvider.value
  }

  get traceType() {
    return this.metadataContextProvider.value?.type
  }

  clearExecutionData(uid?: string, entryType?: 'suite' | 'test') {
    // If we are already tracking a feature-level rerun and this clear is for
    // a child scenario (not the top-level rerun trigger itself), skip resetting
    // execution data so previously-completed scenarios' data is preserved.
    const isChildOfActiveRerun = !!(
      uid &&
      rerunState.activeRerunSuiteUid &&
      uid !== rerunState.activeRerunSuiteUid
    )

    if (uid && this.#severalRerun) {
      this.#markTestAsRunning(uid, entryType)
      return
    }

    if (!isChildOfActiveRerun) {
      this.#clearRowsOf(uid)
    }

    // When the backend sends clearExecutionData with no uid (e.g. a full Nightwatch
    // rerun), immediately mark all suites as running so the spinner shows instead
    // of the previous run's terminal state (passed/failed).
    if (!uid) {
      rerunState.activeRerunSuiteUid = undefined
      this.#markTestAsRunning(RUN_ALL_UID, 'suite')
      return
    }

    // Track the top-level rerun suite uid so we can identify child-scenario
    // clears (from the Nightwatch backend) and skip their data wipes.
    if (!isChildOfActiveRerun && entryType === 'suite' && uid !== RUN_ALL_UID) {
      rerunState.activeRerunSuiteUid = uid
    }

    // Track explicit single-test reruns so merge logic can keep sibling tests
    // stable while the backend emits suite-level "pending" snapshots.
    if (entryType === 'test' && uid !== RUN_ALL_UID) {
      this.#activeRerunUids = new Set([uid])
    } else if (entryType === 'suite' || uid === RUN_ALL_UID) {
      this.#activeRerunUids = undefined
    }

    if (uid) {
      this.#markTestAsRunning(uid, entryType)
    }
  }

  /** Starts a run of several: only their rows go, so the tests beside them can still be looked at. */
  #startSeveral(entries: NonNullable<ClearExecution['entries']>) {
    const uids = entries.map(({ uid }) => uid)
    this.#clearOwnRows(rerunScope(this.suitesContextProvider.value || [], uids))
    this.#forgetRerun()
    this.#activeRerunUids = new Set(uids)
    this.#severalRerun = true
    entries.forEach(({ uid, entryType }) =>
      this.#markTestAsRunning(uid, entryType)
    )
    window.dispatchEvent(new CustomEvent(SEVERAL_STARTED_EVENT))
  }

  #forgetRerun() {
    rerunState.activeRerunSuiteUid = undefined
    this.#activeRerunUids = undefined
    this.#severalRerun = false
  }

  /** A rerun started while other tests still run clears its own rows only. */
  #clearRowsOf(uid: string | undefined) {
    const suites = this.suitesContextProvider.value || []
    const scope =
      uid && uid !== RUN_ALL_UID ? rerunScope(suites, [uid]) : undefined
    if (scope?.othersRunning) {
      this.#clearOwnRows(scope)
    } else {
      this.#resetExecutionData()
    }
  }

  #clearOwnRows(scope: RerunScope) {
    const suites = this.suitesContextProvider.value || []
    const commands = this.commandsContextProvider.value || []
    const left = rowsBeside(commands, scope.own, suites)
    this.commandsContextProvider.setValue(left)
    for (const provider of [
      this.mutationsContextProvider,
      this.consoleLogsContextProvider,
      this.networkRequestsContextProvider
    ] as { value?: { timestamp: number }[]; setValue(v: unknown[]): void }[]) {
      provider.setValue(recordedBeside(provider.value || [], commands, left))
    }
    this.#host.requestUpdate()
  }

  #markTestAsRunning(uid: string, entryType?: 'suite' | 'test') {
    if (uid === RUN_ALL_UID) {
      this.#retries.forget()
    }
    const suites = this.suitesContextProvider.value || []
    const updated =
      uid === RUN_ALL_UID
        ? markAllRunning(suites)
        : markSpecificRunning(suites, uid, entryType)
    this.suitesContextProvider.setValue(updated)
    this.#host.requestUpdate()
  }

  hostConnected() {
    void this.#bootstrap()
  }

  // `show-trace` serves one zip to open, or several to list; either skips the live WS.
  async #bootstrap() {
    // Hosted, there is no backend: the trace arrives as a file the viewer picks.
    if (HOSTED_PLAYER) {
      return
    }
    const served = await probeServedTraces()
    if (!served) {
      return this.#connectWebSocket()
    }
    this.connecting = false
    this.#playerMode = true
    this.#host.requestUpdate()
    if ('payload' in served) {
      const { data, archive } = openLegacyTrace(served.payload)
      return this.loadPlayerData(data, archive)
    }
    const { run } = served
    if (run.length === 1) {
      try {
        return await this.openTraceArchive(await run[0].read())
      } catch (err) {
        console.error(`Failed to open ${run[0].path}`, err)
      }
    }
    this.onServedRun?.(run)
    this.#host.requestUpdate()
  }

  /** Shows a trace; `archive` is where its images, bodies and page resources are read from, and is closed when the next trace loads. */
  async loadPlayerData(data: TracePlayerData, archive?: TraceArchiveClient) {
    const prepared = await this.#playerLoads.prepare(data, archive)
    if (!prepared) {
      return
    }
    this.#playerMode = true
    this.framesContextProvider.setValue(data.frames)
    this.actionGroupsContextProvider.setValue(data.groups)
    this.transcriptContextProvider.setValue(data.transcript)
    this.playerArchiveContextProvider.setValue(prepared.archive)
    // The cache only backs a live socket; a player trace there would replay as the next live run.
    this.loadTraceFile(data.trace, false)
    archivedResources.load(prepared.resources)
    this.hasConnectionProvider.setValue(true)
    this.#host.requestUpdate()
  }

  async openTraceArchive(...args: Parameters<typeof readTraceArchive>) {
    const { data, archive } = await readTraceArchive(...args)
    await this.loadPlayerData(data, archive)
  }

  #connectWebSocket() {
    const wsUrl = `ws://${window.location.host}/client`
    const ws = (this.#ws = new WebSocket(wsUrl))

    ws.addEventListener('open', () => {
      this.connecting = false
      archivedResources.passThrough(window.location.origin)
      this.hasConnectionProvider.setValue(true)
      ws.addEventListener('message', (event) => this.#messages.push(event))
      return this.#host.requestUpdate()
    })

    // Whatever ended the server ended the run, and nobody is left to say so.
    ws.addEventListener('close', () =>
      this.runPlanContextProvider.setValue(undefined)
    )

    ws.addEventListener('error', () => {
      this.connecting = false
      this.#host.requestUpdate()
      const cached = readCachedTrace()
      if (cached) {
        this.loadTraceFile(cached)
      }
    })
  }

  hostDisconnected() {
    if (this.#ws) {
      this.#ws.close()
      this.#ws = undefined
      this.#messages.clear()
    }
  }

  #handleClearExecutionScope(data: unknown): void {
    const { uid, entryType, entries, clearSuiteTree, runStart } =
      data as ClearExecution
    if (runStart) {
      this.#retries.runStarted()
    }
    if (entries) {
      this.#startSeveral(entries)
      return
    }
    // A run is starting, so nothing is in flight for the child-clear rules
    // below to apply to. Those latches track ONE rerun; left standing they
    // made the next rerun at a different scope look like a child clear of the
    // last one, and its wipe was skipped — so pressing Rerun on a suite and
    // then on the file (or on Tests) kept the previous run's actions, console
    // and network rows and grew them run after run.
    if (runStart) {
      this.#forgetRerun()
    }
    this.clearExecutionData(uid, entryType)
    if (clearSuiteTree) {
      this.suitesContextProvider.setValue([])
      this.#retries.forget()
      this.#forgetRerun()
      this.#lastSeenRunTimestamp = 0
    }
  }

  // Returns true if the control scope was fully handled and the regular
  // dispatch should be skipped. Caller is responsible for requestUpdate().
  #handleControlScope(scope: string, data: unknown): boolean {
    if (scope === WS_SCOPE.testStopped) {
      this.#handleTestStopped(data as WsPayloadFor<'testStopped'> | undefined)
      return true
    }
    if (scope === WS_SCOPE.runPlan) {
      const plan = data as WsPayloadFor<typeof WS_SCOPE.runPlan>
      this.runPlanContextProvider.setValue(plan.files && plan)
      return true
    }
    if (scope === 'screencast') {
      this.recordingsContextProvider.setValue([
        ...this.recordingsContextProvider.value,
        data as Recording
      ])
      return true
    }
    if (scope === WS_SCOPE.clearExecutionData) {
      this.#handleClearExecutionScope(data)
      return true
    }
    if (scope === WS_SCOPE.replaceCommand) {
      const { oldTimestamp, command } =
        data as SocketMessage<'replaceCommand'>['data']
      this.#handleReplaceCommand(oldTimestamp, command)
      return true
    }
    if (scope === WS_SCOPE.fileSaved) {
      window.dispatchEvent(
        new CustomEvent(FILE_SAVED_EVENT, {
          detail: data as WsPayloadFor<'fileSaved'>
        })
      )
      return true
    }
    if (scope === BASELINE_WS_SCOPE.saved) {
      const { testUid, attempt } = data as SocketMessage<
        typeof BASELINE_WS_SCOPE.saved
      >['data']
      this.#handleBaselineSaved(testUid, attempt)
      return true
    }
    if (scope === BASELINE_WS_SCOPE.cleared) {
      const { testUid } = data as SocketMessage<
        typeof BASELINE_WS_SCOPE.cleared
      >['data']
      this.#handleBaselineCleared(testUid)
      return true
    }
    return false
  }

  #dispatchDataScope(scope: string, data: unknown): void {
    if (scope === 'mutations') {
      this.#handleMutationsUpdate(data as TraceMutation[])
    } else if (scope === 'logs') {
      this.#handleLogsUpdate(data as string[])
    } else if (scope === 'commands') {
      this.#handleCommandsUpdate(data as CommandLog[])
    } else if (scope === 'metadata') {
      this.#handleMetadataUpdate(data as Metadata)
    } else if (scope === 'consoleLogs') {
      this.#handleConsoleLogsUpdate(data as ConsoleLog[])
    } else if (scope === 'networkRequests') {
      this.#handleNetworkRequestsUpdate(data as NetworkRequest[])
    } else if (scope === 'sources') {
      this.#handleSourcesUpdate(data as Record<string, string>)
    } else if (scope === 'suites') {
      if (this.#shouldResetForNewRun(data)) {
        this.#retries.runStarted()
        this.#resetExecutionData()
      }
      this.#handleSuitesUpdate(data)
    }
  }

  #handleSocketMessage(event: MessageEvent) {
    try {
      const { scope, data, worker } = JSON.parse(event.data) as SocketMessage
      if (!data) {
        return
      }
      noteWorker(data, worker)
      if (scope === 'suites') {
        const payloads = [data].flat() as Record<string, SuiteStatsFragment>[]
        noteTestWorkers(rootSuitesOf(payloads), worker)
      }
      if (this.#handleControlScope(scope, data)) {
        this.#host.requestUpdate()
        return
      }
      this.#dispatchDataScope(scope, data)
      this.#host.requestUpdate()
    } catch (e: unknown) {
      console.warn(`Failed to parse socket message: ${(e as Error).message}`)
    }
  }

  #shouldResetForNewRun(data: unknown): boolean {
    const { shouldReset, newLastSeenTimestamp } = shouldResetForNewRun(
      data,
      {
        lastSeenRunTimestamp: this.#lastSeenRunTimestamp,
        activeRerunSuiteUid: rerunState.activeRerunSuiteUid
      },
      this.suitesContextProvider.value || []
    )
    this.#lastSeenRunTimestamp = newLastSeenTimestamp
    // The press cleared for a rerun already; its suite starting is no other run.
    const rerun = this.#activeRerunUids
    return (
      shouldReset &&
      !(
        rerun &&
        rerunScope(this.suitesContextProvider.value || [], rerun).running
      )
    )
  }

  #resetExecutionData() {
    // Clear ONLY execution visualization data
    this.mutationsContextProvider.setValue([])
    this.commandsContextProvider.setValue([])
    this.logsContextProvider.setValue([])
    this.consoleLogsContextProvider.setValue([])
    this.networkRequestsContextProvider.setValue([])
    this.recordingsContextProvider.setValue([])

    // Keep suitesContextProvider intact - test list stays visible
    // Keep metadata and sources - they're environment-level

    // Force synchronous re-render
    this.#host.requestUpdate()
  }

  #handleTestStopped(data?: WsPayloadFor<'testStopped'>) {
    this.#forgetRerun()
    const suites = this.suitesContextProvider.value || []
    this.suitesContextProvider.setValue(
      markRunningAsStopped(
        suites,
        data?.reason,
        data?.uids ? rerunScope(suites, data.uids).own : undefined
      )
    )
  }

  #handleMutationsUpdate(data: TraceMutation[]) {
    this.mutationsContextProvider.setValue([
      ...(this.mutationsContextProvider.value || []),
      ...data
    ])
  }

  #handleCommandsUpdate(data: CommandLog[]) {
    this.commandsContextProvider.setValue([
      ...(this.commandsContextProvider.value || []),
      ...data
    ])
  }

  #handleReplaceCommand(oldTimestamp: number, newCommand: CommandLog) {
    this.commandsContextProvider.setValue(
      replaceCommand(
        this.commandsContextProvider.value || [],
        oldTimestamp,
        newCommand
      )
    )
  }

  #handleConsoleLogsUpdate(data: ConsoleLog[]) {
    this.consoleLogsContextProvider.setValue([
      ...(this.consoleLogsContextProvider.value || []),
      ...data
    ])
  }

  #handleNetworkRequestsUpdate(data: NetworkRequest[]) {
    this.networkRequestsContextProvider.setValue(
      mergeNetworkRequests(
        this.networkRequestsContextProvider.value || [],
        data
      )
    )
  }

  #handleMetadataUpdate(data: Metadata) {
    const { bySession, currentSessionId, active } = mergeSessionMetadata(
      {
        bySession: this.metadataBySessionContextProvider.value || {},
        currentSessionId: this.#currentSessionId
      },
      data
    )
    this.#currentSessionId = currentSessionId
    this.metadataBySessionContextProvider.setValue(bySession)
    this.metadataContextProvider.setValue(active)
  }

  #handleSourcesUpdate(data: Record<string, string>) {
    const known = this.sourcesContextProvider.value || {}
    if (this.#retries.sourcesRead(known, data)) {
      const suites = this.suitesContextProvider.value || []
      this.#retries.mark([...suiteMapOf(suites).values()])
      this.suitesContextProvider.setValue([...suites])
    }
    const merged = { ...known, ...data }
    this.sourcesContextProvider.setValue(merged)
  }

  #handleSuitesUpdate(data: unknown) {
    const payloads = Array.isArray(data)
      ? (data as Record<string, SuiteStatsFragment>[])
      : ([data] as Record<string, SuiteStatsFragment>[])
    const suiteMap = suiteMapOf(this.suitesContextProvider.value || [])
    // Canonicalize uids for root suites so a rerun whose reporter assigned a
    // different uid still merges into the original row.
    const existingRootSuites = Array.from(suiteMap.values())
    const incomingRootSuites = rootSuitesOf(payloads)
    const mergeCtx = {
      activeRerunUids: this.#activeRerunUids,
      activeRerunSuiteUid: rerunState.activeRerunSuiteUid
    }
    const canonicalizedRoots = canonicalizeUids(
      existingRootSuites,
      incomingRootSuites
    )
    canonicalizedRoots.forEach((suite) => {
      if (!suite?.uid) {
        return
      }
      const existing = suiteMap.get(suite.uid)
      const merged = existing ? mergeSuite(existing, suite, mergeCtx) : suite
      suiteMap.set(suite.uid, merged)
    })
    this.#retries.mark([...suiteMap.values()])
    this.suitesContextProvider.setValue(
      Array.from(suiteMap.entries()).map(([uid, suite]) => ({ [uid]: suite }))
    )

    // Once the active rerun suite reaches a terminal state, clear the tracking
    // flag so subsequent CLI-triggered runs can be detected normally.
    if (rerunState.activeRerunSuiteUid) {
      const activeSuite = suiteMap.get(rerunState.activeRerunSuiteUid)
      if (activeSuite?.end) {
        rerunState.activeRerunSuiteUid = undefined
      }
    }
  }

  #handleLogsUpdate(data: string[]) {
    this.logsContextProvider.setValue(data)
  }

  loadTraceFile(traceFile: TraceLog, cache = true) {
    if (cache) {
      cacheTrace(traceFile)
    }
    archivedResources.clear()
    this.mutationsContextProvider.setValue(
      traceFile.mutations as TraceMutation[]
    )
    this.logsContextProvider.setValue(traceFile.logs)
    this.consoleLogsContextProvider.setValue(traceFile.consoleLogs)
    this.networkRequestsContextProvider.setValue(
      traceFile.networkRequests || []
    )
    this.metadataContextProvider.setValue(traceFile.metadata)
    // Trace files hold a single session; seed the per-session map so the
    // Metadata tab shows it (keyed by sessionId when present).
    const traceSessionId = traceFile.metadata?.sessionId
    this.metadataBySessionContextProvider.setValue(
      traceSessionId ? { [traceSessionId]: traceFile.metadata } : {}
    )
    this.#currentSessionId = traceSessionId
    this.commandsContextProvider.setValue(traceFile.commands)
    this.sourcesContextProvider.setValue(traceFile.sources)
    this.suitesContextProvider.setValue(
      (traceFile.suites || []) as Record<string, SuiteStatsFragment>[]
    )
  }
}
