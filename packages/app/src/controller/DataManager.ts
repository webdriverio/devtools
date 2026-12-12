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
  hasConnectionContext,
  baselineContext,
  selectedTestUidContext,
  selectedSessionContext,
  shownSessionContext,
  framesContext,
  actionGroupsContext,
  transcriptContext,
  playerArchiveContext
} from './context.js'
import { BASELINE_WS_SCOPE, WS_SCOPE } from '@wdio/devtools-shared'
import { HOSTED_PLAYER } from './constants.js'
import { cacheTrace, readCachedTrace } from './trace-cache.js'
import { archivedResources } from '../components/browser/archived-resources.js'
import { readTraceArchive, type TraceArchiveClient } from './trace-archive.js'
import { PlayerTraceLoads } from './player-trace.js'
import { openLegacyTrace } from './legacy-trace.js'
import { probeServedTraces } from './trace-serve.js'
import type { TraceSource } from '../utils/trace-sources.js'
import { RUN_ALL_UID } from '../components/sidebar/constants.js'
import { rerunState } from './rerunState.js'
import type { SuiteStatsFragment, SocketMessage } from './types.js'
import {
  canonicalizeUids,
  mergeSuite,
  rootSuitesOf,
  suiteMapOf
} from './suite-merge.js'
import {
  markAllRunning,
  markSpecificRunning,
  markRunningAsStopped
} from './mark-running.js'
import { SessionBuckets, DEFAULT_SESSION_KEY } from './session-buckets.js'
import { shouldResetForNewRun } from './run-detection.js'
import type { SessionDataKind } from './session-buckets.js'
import { PENDING_SESSION_KEY, mergeSessionMetadata } from './contextUpdates.js'

export class DataManagerController implements ReactiveController {
  #ws?: WebSocket
  #host: ReactiveControllerHost & HTMLElement
  #lastSeenRunTimestamp = 0
  #activeRerunTestUid?: string
  /** Most-recently-seen browser sessionId — target for metadata messages
   *  that arrive without their own sessionId (e.g. url updates). */
  #currentSessionId?: string
  readonly #sessions = new SessionBuckets()
  /** Bucket currently published into the data contexts. */
  #publishedKey = DEFAULT_SESSION_KEY
  /** A cold rerun gets new session ids; the instance name carries the selection over to the new one. */
  #pendingInstanceName?: string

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
  hasConnectionProvider: ContextProvider<typeof hasConnectionContext>
  baselineContextProvider: ContextProvider<typeof baselineContext>
  selectedTestUidContextProvider: ContextProvider<typeof selectedTestUidContext>
  selectedSessionContextProvider: ContextProvider<typeof selectedSessionContext>
  shownSessionContextProvider: ContextProvider<typeof shownSessionContext>
  framesContextProvider: ContextProvider<typeof framesContext>
  actionGroupsContextProvider: ContextProvider<typeof actionGroupsContext>
  transcriptContextProvider: ContextProvider<typeof transcriptContext>
  playerArchiveContextProvider: ContextProvider<typeof playerArchiveContext>

  #playerMode = false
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
    this.hasConnectionProvider = this.#provide(hasConnectionContext, false)
    this.baselineContextProvider = this.#provide(
      baselineContext,
      new Map<string, PreservedAttempt>()
    )
    this.selectedTestUidContextProvider = this.#provide(selectedTestUidContext)
    this.selectedSessionContextProvider = this.#provide(selectedSessionContext)
    this.shownSessionContextProvider = this.#provide(shownSessionContext)
    this.framesContextProvider = this.#provide(framesContext, [])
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

  setSelectedSession(sessionId: string | undefined) {
    this.selectedSessionContextProvider.setValue(sessionId)
    if (this.#sessions.hasData()) {
      this.#publish()
    }
    this.#publishMetadata()
  }

  /** The session the metadata dropdown shows with no selection, so the panes and the dropdown agree. */
  #metadataFallbackKey(): string | undefined {
    const keys = Object.keys(
      this.metadataBySessionContextProvider.value ?? {}
    ).filter((key) => key !== PENDING_SESSION_KEY)
    return keys[keys.length - 1]
  }

  /** A reloaded multiremote instance's later session has metadata but no bucket: its frames keep the instance's first session id. */
  #bucketKey(metadataKey: string | undefined): string | undefined {
    if (metadataKey === undefined || this.#sessions.has(metadataKey)) {
      return metadataKey
    }
    const bySession = this.metadataBySessionContextProvider.value ?? {}
    const instanceName = bySession[metadataKey]?.instanceName
    if (!instanceName) {
      return metadataKey
    }
    return (
      Object.keys(bySession).find(
        (key) =>
          bySession[key]?.instanceName === instanceName &&
          this.#sessions.has(key)
      ) ?? metadataKey
    )
  }

  /** With two or more sessions the panels show the selected one's metadata, not the last reporter's. */
  #publishMetadata(active = this.metadataContextProvider.value) {
    const bySession = this.metadataBySessionContextProvider.value ?? {}
    const sessionCount = Object.keys(bySession).filter(
      (key) => key !== PENDING_SESSION_KEY
    ).length
    if (sessionCount < 2) {
      this.metadataContextProvider.setValue(active)
      return
    }
    const key =
      this.selectedSessionContextProvider.value ?? this.#metadataFallbackKey()
    this.metadataContextProvider.setValue(
      (key !== undefined && bySession[key]) || active
    )
  }

  #publish(kind?: SessionDataKind) {
    const key = this.#sessions.resolve(
      this.#bucketKey(this.selectedSessionContextProvider.value),
      this.#bucketKey(this.#metadataFallbackKey())
    )
    const all = key !== this.#publishedKey || !kind
    this.#publishedKey = key
    this.shownSessionContextProvider.setValue(
      key === DEFAULT_SESSION_KEY ? undefined : key
    )
    const data = this.#sessions.get(key)
    if (all || kind === 'commands') {
      this.commandsContextProvider.setValue(data.commands)
    }
    if (all || kind === 'mutations') {
      this.mutationsContextProvider.setValue(data.mutations)
    }
    if (all || kind === 'consoleLogs') {
      this.consoleLogsContextProvider.setValue(data.consoleLogs)
    }
    if (all || kind === 'networkRequests') {
      this.networkRequestsContextProvider.setValue(data.networkRequests)
    }
    if (all || kind === 'sources') {
      this.sourcesContextProvider.setValue(data.sources)
    }
  }

  #handleBaselineSaved(testUid: string, attempt: PreservedAttempt) {
    const previous = this.baselineContextProvider.value?.get(testUid)
    const next = new Map(this.baselineContextProvider.value || new Map())
    next.set(testUid, attempt)
    this.baselineContextProvider.setValue(next)
    // Select a newly preserved test so Compare finds the pair; a rerun updating the same baseline leaves the selection alone.
    if (previous?.capturedAt !== attempt.capturedAt) {
      this.selectedTestUidContextProvider.setValue(testUid)
      // Compare's latest side is the shown session, so show the instance the baseline was captured from.
      if (attempt.sessionId && attempt.sessionId !== this.#publishedKey) {
        this.setSelectedSession(attempt.sessionId)
      }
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

    if (!isChildOfActiveRerun) {
      this.#resetExecutionData()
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
      this.#activeRerunTestUid = uid
    } else if (entryType === 'suite' || uid === RUN_ALL_UID) {
      this.#activeRerunTestUid = undefined
    }

    if (uid) {
      this.#markTestAsRunning(uid, entryType)
    }
  }

  #markTestAsRunning(uid: string, entryType?: 'suite' | 'test') {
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
    this.#playerMode = true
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
      this.hasConnectionProvider.setValue(true)
      ws.addEventListener('message', this.#handleSocketMessage.bind(this))
      return this.#host.requestUpdate()
    })

    ws.addEventListener('error', () => {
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
    }
  }

  #handleClearExecutionScope(data: unknown): void {
    const { uid, entryType, clearSuiteTree, runStart } =
      data as SocketMessage<'clearExecutionData'>['data']
    // A run is starting, so nothing is in flight for the child-clear rules
    // below to apply to. Those latches track ONE rerun; left standing they
    // made the next rerun at a different scope look like a child clear of the
    // last one, and its wipe was skipped — so pressing Rerun on a suite and
    // then on the file (or on Tests) kept the previous run's actions, console
    // and network rows and grew them run after run.
    if (runStart) {
      rerunState.activeRerunSuiteUid = undefined
      this.#activeRerunTestUid = undefined
    }
    this.clearExecutionData(uid, entryType)
    if (clearSuiteTree) {
      this.suitesContextProvider.setValue([])
      this.#activeRerunTestUid = undefined
      rerunState.activeRerunSuiteUid = undefined
      this.#lastSeenRunTimestamp = 0
    }
  }

  // Returns true if the control scope was fully handled and the regular
  // dispatch should be skipped. Caller is responsible for requestUpdate().
  #handleControlScope(
    scope: string,
    data: unknown,
    sessionId?: string
  ): boolean {
    if (scope === WS_SCOPE.testStopped) {
      this.#handleTestStopped(data as WsPayloadFor<'testStopped'> | undefined)
      return true
    }
    if (scope === 'screencast') {
      const { sessionId, startTime, duration } = data as {
        sessionId: string
        startTime?: number
        duration?: number
      }
      window.dispatchEvent(
        new CustomEvent('screencast-ready', {
          detail: { sessionId, startTime, duration }
        })
      )
      return true
    }
    if (scope === WS_SCOPE.clearExecutionData) {
      this.#handleClearExecutionScope(data)
      return true
    }
    if (scope === WS_SCOPE.replaceCommand) {
      const { oldTimestamp, command } =
        data as SocketMessage<'replaceCommand'>['data']
      this.#sessions.replaceCommand(
        sessionId ?? DEFAULT_SESSION_KEY,
        oldTimestamp,
        command
      )
      this.#publish('commands')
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

  #dispatchDataScope(scope: string, data: unknown, sessionId?: string): void {
    const key = sessionId ?? DEFAULT_SESSION_KEY
    if (scope === 'mutations') {
      this.#sessions.addMutations(key, data as TraceMutation[])
      this.#publish('mutations')
    } else if (scope === 'logs') {
      this.#handleLogsUpdate(data as string[])
    } else if (scope === 'commands') {
      this.#sessions.addCommands(key, data as CommandLog[])
      this.#publish('commands')
    } else if (scope === 'metadata') {
      this.#handleMetadataUpdate(data as Metadata, sessionId)
    } else if (scope === 'consoleLogs') {
      this.#sessions.addConsoleLogs(key, data as ConsoleLog[])
      this.#publish('consoleLogs')
    } else if (scope === 'networkRequests') {
      this.#sessions.addNetworkRequests(key, data as NetworkRequest[])
      this.#publish('networkRequests')
    } else if (scope === 'sources') {
      this.#sessions.addSources(key, data as Record<string, string>)
      this.#publish('sources')
    } else if (scope === 'suites') {
      if (this.#shouldResetForNewRun(data)) {
        this.#resetExecutionData()
      }
      this.#handleSuitesUpdate(data)
    }
  }

  #handleSocketMessage(event: MessageEvent) {
    try {
      const { scope, data, sessionId } = JSON.parse(event.data) as SocketMessage
      if (!data) {
        return
      }
      if (this.#handleControlScope(scope, data, sessionId || undefined)) {
        this.#host.requestUpdate()
        return
      }
      this.#dispatchDataScope(scope, data, sessionId || undefined)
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
    return shouldReset
  }

  #resetExecutionData() {
    const selected = this.selectedSessionContextProvider.value
    this.#pendingInstanceName =
      selected === undefined
        ? undefined
        : this.metadataBySessionContextProvider.value?.[selected]?.instanceName
    // Clear ONLY execution visualization data
    this.#sessions.clearExecution()
    this.selectedSessionContextProvider.setValue(undefined)
    this.#publish()
    this.#publishMetadata()
    this.mutationsContextProvider.setValue([])
    this.commandsContextProvider.setValue([])
    this.logsContextProvider.setValue([])
    this.consoleLogsContextProvider.setValue([])
    this.networkRequestsContextProvider.setValue([])

    // Keep suitesContextProvider intact - test list stays visible
    // Keep metadata and sources - they're environment-level

    // Force synchronous re-render
    this.#host.requestUpdate()
  }

  #handleTestStopped(data?: WsPayloadFor<'testStopped'>) {
    this.#activeRerunTestUid = undefined
    rerunState.activeRerunSuiteUid = undefined
    const suites = this.suitesContextProvider.value || []
    this.suitesContextProvider.setValue(
      markRunningAsStopped(suites, data?.reason)
    )
  }

  #handleMetadataUpdate(data: Metadata, envelopeSessionId?: string) {
    const { bySession, currentSessionId, active } = mergeSessionMetadata(
      {
        bySession: this.metadataBySessionContextProvider.value || {},
        currentSessionId: this.#currentSessionId
      },
      data.sessionId || !envelopeSessionId
        ? data
        : { ...data, sessionId: envelopeSessionId }
    )
    this.#currentSessionId = currentSessionId
    this.metadataBySessionContextProvider.setValue(bySession)
    if (
      currentSessionId !== undefined &&
      this.#pendingInstanceName !== undefined &&
      bySession[currentSessionId]?.instanceName === this.#pendingInstanceName
    ) {
      this.#pendingInstanceName = undefined
      this.setSelectedSession(currentSessionId)
    }
    this.#publishMetadata(active)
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
      activeRerunTestUid: this.#activeRerunTestUid,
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
    this.#sessions.clear()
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
