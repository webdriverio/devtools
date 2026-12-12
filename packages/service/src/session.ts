import url from 'node:url'

import logger from '@wdio/logger'
import { parse } from 'stack-trace'
import { SevereServiceError } from 'webdriverio'
import type { WebDriverCommands } from '@wdio/protocols'

import { PAGE_TRANSITION_COMMANDS } from './constants.js'
import {
  decorateSelector,
  forgetElementSelectors,
  isElementCommand,
  nextLastSelector,
  rememberElementSelector,
  selectorForCommand
} from './command-selectors.js'
import {
  isNativeAppSession,
  sessionHasDocument,
  observesPage
} from '@wdio/devtools-shared'
import { isAppiumSession } from './mobile.js'
import {
  applyPerformanceData,
  collectorDrainExpression,
  drainCollectorWithRecovery,
  errorMessage,
  failedRowFields,
  foldedStartTime,
  forgetStartedResponse,
  getRequestType,
  handleBidiResponseStarted,
  isSessionGoneError,
  loadCollectorSource,
  loadInjectableScript,
  LOG_SOURCES,
  networkRowId,
  rememberReadValue,
  RetryTracker,
  runningMatcherCall,
  SessionCapturerBase,
  type SessionCapturerOptions,
  type StartedResponse
} from '@wdio/devtools-core'
import { startsBackend } from '@wdio/devtools-shared'
import type {
  DevToolsMode,
  PageSeq,
  TraceMutation
} from '@wdio/devtools-shared'
import type { CommandLog } from './types.js'
import { serializeCommandError } from './command-error.js'
import { toCommandError } from './assert-capture.js'
import { directProbes } from './direct-probes.js'
import {
  drainWithin,
  injectWithin,
  readPerformanceWithin,
  readWithin,
  registerPreloadWithin,
  removePreloadWithin,
  screenshotWithin
} from './capture-calls.js'
import type { CommandNesting } from './command-stack.js'
import { WaitRows } from './wait-rows.js'

const log = logger('@wdio/devtools-service:SessionCapturer')

export class SessionCapturer extends SessionCapturerBase {
  // No `onUpstreamDrop` override here on purpose. `patchConsole` forwards
  // console.warn upstream, so warning about a drop re-enters sendUpstream,
  // drops again and recurses until the stack blows — measured as "Maximum call
  // stack size exceeded" inside the user's own spec. The buffer added in core
  // is what makes drops rare; a diagnostic for the ones that remain has to come
  // from somewhere that cannot be captured.
  /** Set by the plugin at session start. Mirrors the field nightwatch's
   *  capturer already carries, so the capture path can tell the two modes
   *  apart without reaching back into the plugin's options. */
  traceMode: DevToolsMode = 'live'

  #isScriptInjected = false
  /** This run's collector preload: a kept session outlives the run, so it is removed when the run ends. */
  #preloadScript: string | undefined
  #replacedDocumentInLastDrain = false
  /** Whether BiDi has delivered at least one network event. `browser.isBidi`
   *  says a session advertised BiDi; Appium's shim advertises it and sends
   *  nothing, so only a delivered event makes BiDi the network source. */
  #bidiNetworkObserved = false
  /** Session start wall time for trace event timestamps. */
  readonly startWallTime = Date.now()
  /** Last find-element selector — carried forward to the next element command. */
  #lastSelector: string | undefined
  /** Selector resolved during the current assertion. Unlike #lastSelector this
   *  updates on EVERY locator command (even below the top-level boundary), so
   *  it captures the element `expect($('#flash'))` resolves inside the matcher.
   *  Cleared at each matcher start so a value assertion inherits nothing. */
  #lastResolvedSelector: string | undefined
  /** Collapses internal command retries onto a single entry (see #captureOrReplace). */
  #retryTracker = new RetryTracker()
  /** The matcher call each row was issued from, for the rows a matcher issued. */
  #matcherReads = new WeakMap<CommandLog, object>()
  #waitRows = new WaitRows({
    log: () => this.commandsLog,
    nextId: () => this.commandCounter++,
    sendCommand: (row) => this.sendCommand(row),
    sendReplaceCommand: (oldTimestamp, row) =>
      this.sendReplaceCommand(oldTimestamp, row)
  })
  /** The selector each open wait was issued with, restored when it ends: what its condition located is not the test's. */
  #waitSelectors = new Map<number, string | undefined>()
  /** The row of each request hop still waiting for its answer, by `networkRowId`. */
  #pendingNetworkRequests = new Map<string, NetworkRequest>()
  #startedResponses = new Map<string, StartedResponse>()

  constructor(devtoolsOptions: SessionCapturerOptions = {}) {
    super(devtoolsOptions)
    this.patchConsole()
    this.patchStreams()
  }

  /**
   * Reset the last-captured selector so element-scoped commands in the next
   * test don't inherit a stale selector from a previous test.
   */
  resetLastSelector(): void {
    this.#lastSelector = undefined
    this.#lastResolvedSelector = undefined
    forgetElementSelectors()
  }

  /** Record the selector of an element-resolution command, ungated by the
   *  top-level filter — the service calls this for every locator command so an
   *  assertion can recover the element expect() resolved internally. */
  noteResolvedSelector(selector: string): void {
    this.#lastResolvedSelector = selector
  }

  /** Clear the resolved selector at a matcher's start, so only an element
   *  resolved DURING this matcher (an element assertion) is attributed to it —
   *  a value assertion (`expect(x).toBe(y)`) resolves nothing and stays blank. */
  beginAssertionSelector(): void {
    this.#lastResolvedSelector = undefined
  }

  protected override onWsError(err: unknown): void {
    log.error(`Couldn't connect to devtools backend: ${errorMessage(err)}`)
  }

  // Cucumber step files never appear on the WebDriver call stack;
  // the reporter feeds their paths here so the Source tab can resolve them.
  async ensureSourceLoaded(location?: string): Promise<void> {
    if (!location) {
      return
    }
    const absolutePath = location.startsWith('file://')
      ? url.fileURLToPath(location)
      : location
    const sourceFilePath = absolutePath.split(':')[0]
    if (!sourceFilePath) {
      return
    }
    await this.captureSource(sourceFilePath)
  }

  #resolveUserStackFrame(): {
    sourceFileLocation: string
    absolutePath: string
  } {
    const sourceFileLocation =
      parse(new Error(''))
        .filter((frame) => Boolean(frame.getFileName()))
        .map((frame) =>
          [
            frame.getFileName(),
            frame.getLineNumber(),
            frame.getColumnNumber()
          ].join(':')
        )
        .filter(
          (fileName) =>
            !fileName.includes('/node_modules/') &&
            !fileName.includes('<anonymous>)') &&
            !fileName.includes('node:internal') &&
            !fileName.includes('/dist/')
        )
        .shift() || ''
    const absolutePath = sourceFileLocation.startsWith('file://')
      ? url.fileURLToPath(sourceFileLocation)
      : sourceFileLocation
    return { sourceFileLocation, absolutePath }
  }

  async afterCommand(
    browser: WebdriverIO.Browser,
    command: keyof WebDriverCommands,
    args: unknown[],
    result: unknown,
    error: Error | undefined,
    callSource?: string,
    commandStartTime?: number,
    testUid?: string,
    stepUid?: string,
    nesting: CommandNesting = {},
    pageSeq?: PageSeq
  ) {
    this.#restoreWaitSelector(nesting.id)
    const { sourceFileLocation, absolutePath } = this.#resolveUserStackFrame()
    const sourceFilePath = absolutePath.split(':')[0]
    if (sourceFileLocation && sourceFilePath) {
      await this.captureSource(sourceFilePath)
    }
    const commandLogEntry: CommandLog = {
      command,
      args,
      result,
      // Serialized here: an Error's message is non-enumerable, so the raw object reaches the socket as `{}`.
      error: serializeCommandError(error),
      timestamp: Date.now(),
      startTime: commandStartTime,
      callSource: callSource ?? absolutePath,
      testUid,
      stepUid,
      ...(nesting.parentId === undefined ? {} : { parentId: nesting.parentId }),
      ...(pageSeq ? { pageSeq } : {})
    }
    // A native session takes one in LIVE mode, where it is the only visual it
    // can have: no DOM to replay, and the per-action snapshot is trace-only, so
    // skipping it left the player with nothing for any command and the device
    // pane falling back to desktop browser chrome. Trace mode is excluded
    // because the per-action pre-capture already screenshots this command — two
    // Appium round trips at ~1.2s each is the cost #351 exists to remove. A
    // mobile BROWSER session keeps the old behaviour throughout: it replays
    // from its mutation stream.
    const nativeLiveCapture =
      startsBackend(this.traceMode) && isNativeAppSession(browser.capabilities)
    if (
      observesPage(this.traceMode) &&
      (!isAppiumSession(browser) || nativeLiveCapture)
    ) {
      try {
        commandLogEntry.screenshot = await screenshotWithin(
          browser,
          'command screenshot'
        )
      } catch (screenshotError) {
        log.warn(
          `failed to capture screenshot: ${(screenshotError as Error).message}`
        )
      }
    }
    const cmd = String(command)
    this.#lastSelector = nextLastSelector(cmd, args, this.#lastSelector)
    rememberElementSelector(cmd, args, result)
    const targetSelector = selectorForCommand(args, this.#lastSelector)
    decorateSelector(commandLogEntry, cmd, args, targetSelector)
    // Driver-level reads (a title, a url) record that no element owns their value.
    if (!error) {
      rememberReadValue(
        result,
        isElementCommand(cmd) ? targetSelector : undefined,
        this.sessionId
      )
    }

    // A hybrid app's webview HAS a document, and the switch command carries
    // the context it moved to, so following it costs nothing. Recorded after
    // the command so a failed switch does not move the capture's idea of where
    // the session is.
    // Appium's command, so not in WebDriverCommands — compared as a string.
    if (String(command) === 'switchContext' && !error) {
      this.currentContext =
        typeof args[0] === 'string'
          ? args[0]
          : (args[0] as { name?: string })?.name
    }

    this.#recordRow(commandLogEntry, nesting)
    // Capture trace + perf on commands that could trigger a page transition.
    // Skipped when there is no document to run either script in; a mobile
    // BROWSER session has one, so it keeps both.
    if (
      sessionHasDocument(browser.capabilities, this.currentContext) &&
      PAGE_TRANSITION_COMMANDS.includes(command)
    ) {
      await Promise.all([
        this.#capturePerformance(browser, commandLogEntry, args),
        this.captureTrace(browser)
      ])
    }
  }

  /**
   * Send a command, collapsing internal framework retries onto one entry. WDIO
   * polls some commands (e.g. an assertion repeatedly calling `getText`); each
   * poll fires `afterCommand`, so without this the UI fills with duplicate
   * rows. A matching signature (same command + args + call site) replaces the
   * previous entry in place — mirroring the nightwatch and selenium adapters.
   */
  #captureOrReplace(entry: CommandLog & { _id?: number }) {
    const call = runningMatcherCall()
    const sig = RetryTracker.signature(
      entry.command,
      entry.args,
      entry.callSource
    )
    if (this.#retryTracker.isRetry(sig)) {
      const prev = this.commandsLog.find(
        (c) =>
          (c as CommandLog & { _id?: number })._id === this.#retryTracker.lastId
      ) as (CommandLog & { _id?: number }) | undefined
      const oldTimestamp = prev?.timestamp ?? entry.timestamp
      if (prev) {
        entry._id = prev._id
        entry.startTime = foldedStartTime(prev.startTime, entry.startTime)
        Object.assign(prev, entry)
      } else {
        this.commandsLog.push(entry)
      }
      this.#noteMatcherRead(prev ?? entry, call)
      this.sendReplaceCommand(oldTimestamp, entry)
      this.#retryTracker.recordCapture(sig, entry._id ?? null)
      return
    }
    this.commandsLog.push(entry)
    this.#noteMatcherRead(entry, call)
    const id = this.sendCommand(entry)
    this.#retryTracker.recordCapture(sig, id)
  }

  /** Remembers which matcher call issued a row, so a hookless matcher folds only into its own read. */
  #noteMatcherRead(row: CommandLog, call: object | undefined): void {
    if (call) {
      this.#matcherReads.set(row, call)
    } else {
      this.#matcherReads.delete(row)
    }
  }

  /** Closes a wait or page load left running when its test or step ended, with that test's failure or as passed; an assertion failure stays on its own row. */
  closeOpenRow(id: number, testError: unknown, endedAt: number): void {
    this.#restoreWaitSelector(id)
    this.#waitRows.closeOpen(id, toCommandError(testError), endedAt)
    this.#retryTracker.reset()
  }

  /** Drop retry state at test/scenario boundaries so a deliberate re-issue of
   *  the same call in the next test counts as fresh, not a retry. */
  resetRetryTracker(): void {
    this.#retryTracker.reset()
    this.#waitRows.reset()
    this.#waitSelectors.clear()
  }

  #recordRow(entry: CommandLog, nesting: CommandNesting) {
    if (nesting.id !== undefined) {
      this.#waitRows.close(entry, nesting.id)
      // A wait is never a retry of the command before it, nor is the command after it a retry of that one.
      this.#retryTracker.reset()
    } else if (nesting.parentId !== undefined) {
      this.#waitRows.send(entry)
    } else {
      this.#captureOrReplace(entry)
    }
  }

  // What a wait's condition located is not what the test was acting on.
  #restoreWaitSelector(id: number | undefined) {
    if (id !== undefined && this.#waitSelectors.has(id)) {
      this.#lastSelector = this.#waitSelectors.get(id)
      this.#waitSelectors.delete(id)
    }
  }

  /** Sends a wait as a running row (no result, no error) carrying a fresh `id`, so what it issues can name it while it runs. */
  openWait(entry: CommandLog): number {
    entry.running = true
    entry.callSource ??= this.#resolveUserStackFrame().absolutePath
    decorateSelector(
      entry,
      String(entry.command),
      entry.args,
      selectorForCommand(entry.args, this.#lastSelector)
    )
    const id = this.#waitRows.send(entry)
    this.#waitSelectors.set(id, this.#lastSelector)
    return id
  }

  /** Moves the start of a row still running, such as a wait's, keeping the key its finished row replaces it by. */
  restartOpenRow(id: number, startTime: number): void {
    this.#waitRows.restart(id, startTime)
  }

  /** Sends a page-changing command as a running row while the page loads, so a slow navigation shows at once; its finished row replaces it by id. */
  openCommand(entry: CommandLog): number {
    entry.running = true
    entry.callSource ??= this.#resolveUserStackFrame().absolutePath
    decorateSelector(
      entry,
      String(entry.command),
      entry.args,
      selectorForCommand(entry.args, this.#lastSelector)
    )
    return this.#waitRows.send(entry)
  }

  /** Ingest a node:assert row through the same retry-collapsing path driver
   *  commands use. Its target is whatever the value registry named from the
   *  assert's args: the last resolved element is not evidence, since a title or
   *  url read resolves none. */
  captureAssertCommand(entry: CommandLog): void {
    this.#captureOrReplace(entry)
  }

  /** Ingest the row of a jest matcher on a plain value. Never folded as a retry: its args leave out the value it checked, so the same `expect` in a loop would show as one row. Its target is what the value registry named, as for node:assert. */
  captureExpectCommand(entry: CommandLog): void {
    this.commandsLog.push(entry)
    this.sendCommand(entry)
    // The next command is not a retry of the one before this row.
    this.#retryTracker.reset()
  }

  /** Replaces a plain-value row with the same `expect`'s later run, keeping the first run's start. */
  replaceExpectCommand(previous: CommandLog, entry: CommandLog): void {
    const index = this.commandsLog.indexOf(previous)
    if (index === -1) {
      this.captureExpectCommand(entry)
      return
    }
    entry.startTime = foldedStartTime(previous.startTime, entry.startTime)
    this.commandsLog[index] = entry
    this.sendReplaceCommand(previous.timestamp, entry)
  }

  /** Ingest a synthesized expect row that had no read to fold into. The matcher
   *  resolved its own element (cleared at the matcher's start), so it still
   *  carries the element it targeted. */
  captureMatcherCommand(entry: CommandLog): void {
    if (!entry.selector) {
      entry.selector = this.#lastResolvedSelector
    }
    this.#captureOrReplace(entry)
  }

  /**
   * Fold an expect-matcher assertion into the matcher's value-read command when
   * that read is the most recent captured command (per `isRead`). The read
   * already carries the correct callSource, screenshot, and timeline position —
   * the DOM the matcher evaluated — so replace it in place with the assertion
   * row: one row, no duplicate, and no timing/stack heuristics. WDIO's
   * RetryTracker already collapses a matcher's repeated polls to that one read.
   * Returns false when the last command isn't a matcher read (a value matcher),
   * so the caller emits a fresh assertion row instead.
   *
   * `foldErrored` folds even when the read carries an error — used by the
   * hard-throw path (element never resolved, so afterAssertion never fired and
   * the read threw): relabel the throwing read as the failing expect row rather
   * than leave a raw `getText`. The normal path keeps the guard so a value
   * matcher can't accidentally swallow an unrelated errored command.
   */
  coalesceAssertionIntoLastRead(
    entry: CommandLog,
    isRead: (command: string) => boolean,
    foldErrored = false,
    /** The matcher call whose read this folds into: its most recent read, which need not be the last row. */
    call?: object,
    /** A hookless matcher named its target from its own args; a hooked one keeps the last resolved element. */
    hookless = false
  ): boolean {
    const log = this.commandsLog as (CommandLog & { _id?: number })[]
    const index =
      call === undefined
        ? log.length - 1
        : log.findLastIndex((row) => this.#matcherReads.get(row) === call)
    const last = log[index]
    // A read a wait issued is the wait's poll, not a matcher's read.
    if (
      !last ||
      !isRead(last.command) ||
      last.parentId !== undefined ||
      (last.error && !foldErrored)
    ) {
      return false
    }
    // Replaced by timestamp: a top-level read carries no public `id`, only a wait and the rows it issued do.
    const merged: CommandLog & { _id?: number } = {
      ...entry,
      _id: last._id,
      timestamp: last.timestamp,
      startTime: foldedStartTime(last.startTime, entry.startTime),
      callSource: entry.callSource ?? last.callSource,
      screenshot: entry.screenshot ?? last.screenshot,
      // Where the read fell in its page's order (`recordOrder`), which an ordered replay places the assertion by.
      pageSeq: entry.pageSeq ?? last.pageSeq,
      error: entry.error ?? last.error,
      // The matcher's `args` become the expected value on fold, so record which
      // element the assertion targeted — the selector expect() resolved during
      // this matcher — so the player's overlay can box e.g. `#flash`.
      // A hookless matcher named its target from its own args: a browser matcher has none to borrow.
      selector: hookless
        ? entry.selector
        : (entry.selector ?? this.#lastResolvedSelector)
    }
    log[index] = merged
    this.sendReplaceCommand(last.timestamp, merged)
    if (hookless) {
      // The next call's read is its own, not a retry to fold into this assertion row.
      this.#retryTracker.reset()
    }
    return true
  }

  /**
   * Run the shared Performance API capture script and attach the result to
   * the given CommandLog entry. Same `CAPTURE_PERFORMANCE_SCRIPT` +
   * `applyPerformanceData` selenium and nightwatch use, so the dashboard
   * shows consistent navigation/resources/cookies across all three adapters.
   */
  async #capturePerformance(
    browser: WebdriverIO.Browser,
    entry: CommandLog,
    args: unknown[]
  ): Promise<void> {
    try {
      // Brief settle so navigation entries are populated before we read them.
      await new Promise((resolve) => setTimeout(resolve, 500))
      const payload = await readPerformanceWithin(browser)
      if (applyPerformanceData(entry, payload, args[0] as string | undefined)) {
        this.sendReplaceCommand(entry.timestamp, entry)
      }
    } catch (err) {
      const msg = errorMessage(err)
      // Session torn down between the navigation command and the deferred
      // perf-script execution — expected during teardown of the last test.
      if (isSessionGoneError(msg)) {
        return
      }
      log.warn(`Performance capture failed: ${msg}`)
    }
  }

  async injectScript(browser: WebdriverIO.Browser) {
    if (this.#isScriptInjected) {
      log.info('Script already injected, skipping')
      return
    }

    if (!browser.isBidi) {
      throw new SevereServiceError(
        `Can not set up devtools for session with id "${browser.sessionId}" because it doesn't support WebDriver Bidi`
      )
    }

    this.#isScriptInjected = true
    log.info('Injecting devtools script...')
    let registered = false
    try {
      const functionDeclaration = `async () => { ${await loadCollectorSource()} }`

      // A timed-out registration stays marked injected; a retry would wait out the same ceiling.
      this.#preloadScript = await registerPreloadWithin(
        browser,
        functionDeclaration
      )
      registered = this.#preloadScript !== undefined
    } catch (err) {
      // Leave the guard open so a later attempt (context change, reload) can
      // retry — a stuck guard silently disables DOM capture for the session.
      this.#isScriptInjected = false
      throw err
    }
    if (registered) {
      log.info('✓ Script injected successfully')
    }
  }

  /**
   * Removes this run's collector preload. A kept session (warm reruns, watch mode) outlives the run, and the preloads of
   * every earlier run would otherwise start first in each new document: the first collector to start is the one that
   * stays, so the next run's own (an ordered replay reads its switch when its collector starts) would never run.
   */
  async removePreload(browser: WebdriverIO.Browser): Promise<void> {
    const script = this.#preloadScript
    this.#preloadScript = undefined
    this.#isScriptInjected = false
    if (!script) {
      return
    }
    const failed = await removePreloadWithin(browser, script)
    if (failed) {
      log.warn(`Collector preload not removed: ${failed}`)
    }
  }

  /** Evaluate the collector bundle in the document that is loaded RIGHT NOW.
   *  A preload script only runs for documents created after it was registered,
   *  so this is the only way to instrument a page that loaded while no preload
   *  was in place (the first navigation after `reloadSession()`). Mirrors what
   *  WDIO's own PolyfillManager does — register for future documents, evaluate
   *  into the existing one. The bundle is an async IIFE, so awaiting the
   *  `execute` awaits its startup (which anchors the current DOM). */
  async injectIntoCurrentDocument(browser: WebdriverIO.Browser) {
    const source = await loadInjectableScript()
    // Reached from the drain's recovery path, which runs inside beforeCommand.
    // Without a BiDi preload (a classic-protocol mobile session has none) the
    // first drain always misses the collector and lands here, so this is the
    // in-hook call a serialising driver would deadlock on (#374).
    const direct = directProbes(browser)
    if (direct) {
      await direct.runScript(`return ${source}`)
      return
    }
    await injectWithin(browser, source)
  }

  /** Clear the per-session injection guard so the next `injectScript` re-adds
   *  the preload script. BiDi preload scripts are scoped to one session, so
   *  after `reloadSession()` the new session has none — without this, DOM
   *  capture silently stops after the first session. The guard itself still
   *  prevents double-adding within a single session. */
  resetScriptInjection() {
    this.#isScriptInjected = false
    this.#preloadScript = undefined
  }

  /** Whether the most recent `captureTrace` brought a document this session had
   *  not anchored before. The collector anchors once per document, so a new
   *  anchor means the page was replaced — the end-of-test settle reads this to
   *  know a navigation is still loading, rather than guessing from a clock. */
  get replacedDocumentInLastDrain(): boolean {
    return this.#replacedDocumentInLastDrain
  }

  /** Drain the current page's buffered trace data (mutations/console/network)
   *  into the capturer. Public so the plugin can flush BEFORE a navigating
   *  command, capturing the outgoing page's field edits (value/checked
   *  mutations fire no page transition) before its collector is discarded. */
  async captureTrace(browser: WebdriverIO.Browser, forceAnchor = false) {
    this.#replacedDocumentInLastDrain = false
    // A native app has no document to drain, so the collector probe, the
    // recovery injection and the url read are all round trips that can only
    // fail. Guarded here rather than at each call site, because two of the four
    // asked and two did not.
    if (!sessionHasDocument(browser.capabilities, this.currentContext)) {
      return
    }
    // No `#isScriptInjected` gate: that flag tracks the preload REGISTRATION,
    // and the two cases worth capturing are exactly the ones where it lies — a
    // registration that failed (guard never closed) and a document that loaded
    // before the registration landed (guard closed, collector absent). The drain
    // probe below is the only reliable per-document check, and recovery is
    // gated on being on a real page.
    try {
      // Atomic check+read in a single browser.execute so the collector can't
      // disappear (page navigation) between the existence check and the
      // getTraceData call. Two round-trips left a TOCTOU race that surfaced
      // spurious "Cannot read properties of undefined" errors.
      // forceAnchor: capture the current document before draining — for a final
      // closing navigation whose async initial anchor hasn't run by teardown.
      // Called from inside beforeCommand for a page transition, so on a driver
      // that serialises per session both reads take the direct path (#374).
      const direct = directProbes(browser)
      const payload = await drainCollectorWithRecovery({
        drain: () => this.#drainOnce(browser, direct, forceAnchor),
        injectIntoCurrentDocument: () =>
          this.injectIntoCurrentDocument(browser),
        currentUrl: () =>
          direct
            ? direct.getUrl().then((u) => u ?? '')
            : readWithin(browser, () => browser.getUrl(), 'url read'),
        log: (level, message) => log[level](message)
      })
      if (!payload) {
        return
      }
      // `captureCurrentDom` is the only producer of a mutation carrying a url,
      // and it anchors each document once — so one in this batch is a document
      // the session had not seen. Shape-checked like `processTracePayload`
      // does: this is page-side data, and a throw here would discard the whole
      // payload's console and network streams with it.
      const mutations = (payload as { mutations?: unknown }).mutations
      if (
        Array.isArray(mutations) &&
        mutations.some(
          (mutation) =>
            typeof mutation === 'object' &&
            mutation !== null &&
            'url' in mutation &&
            (mutation as TraceMutation).url !== undefined
        )
      ) {
        this.#replacedDocumentInLastDrain = true
      }
      this.processTracePayload(payload as Record<string, unknown>, {
        driverServesNetwork: this.#bidiNetworkObserved
      })
    } catch (err) {
      log.error(`Failed to capture trace: ${errorMessage(err)}`)
    }
  }

  /** One atomic check-and-read of the collector, asking for page resources when the run stores them. */
  #drainOnce(
    browser: WebdriverIO.Browser,
    direct: ReturnType<typeof directProbes>,
    forceAnchor: boolean
  ): Promise<unknown> {
    const { mode, storedKeys } = this.pageResourceStore
    if (direct) {
      return direct.runScript(
        collectorDrainExpression(forceAnchor, mode, storedKeys)
      )
    }
    return drainWithin(browser, () =>
      browser.execute(
        (anchor, resources, stored) => {
          if (typeof window.wdioTraceCollector === 'undefined') {
            return null
          }
          if (anchor) {
            window.wdioTraceCollector.captureCurrentDom()
          }
          return window.wdioTraceCollector.getTraceData(
            resources === 'none' ? undefined : { resources, stored }
          )
        },
        forceAnchor,
        mode,
        [...storedKeys]
      )
    )
  }

  // Protocol-level capture survives pages that rewrite their own console.
  #stringifyBidiLogArg(
    a: { type?: string; value?: unknown } | undefined
  ): string {
    if (a && 'value' in a && a.value !== undefined) {
      try {
        return typeof a.value === 'string' ? a.value : JSON.stringify(a.value)
      } catch {
        return String(a.value)
      }
    }
    return `[${a?.type ?? 'unknown'}]`
  }

  #mapBidiLogType(method?: string, level?: string): ConsoleLogs['type'] {
    const methodToType: Record<string, ConsoleLogs['type']> = {
      log: 'log',
      info: 'info',
      warn: 'warn',
      error: 'error',
      debug: 'log',
      trace: 'log'
    }
    const levelToType: Record<string, ConsoleLogs['type']> = {
      info: 'info',
      warn: 'warn',
      error: 'error',
      debug: 'log'
    }
    return methodToType[method ?? ''] ?? levelToType[level ?? ''] ?? 'log'
  }

  handleLogEntryAdded(event: {
    type?: 'console' | 'javascript'
    level?: 'debug' | 'info' | 'warn' | 'error'
    text?: string
    method?: string
    timestamp?: number
    args?: Array<{ type?: string; value?: unknown }>
  }) {
    const type = this.#mapBidiLogType(event.method, event.level)
    const args: string[] = Array.isArray(event.args)
      ? event.args.map((a) => this.#stringifyBidiLogArg(a))
      : event.text
        ? [event.text]
        : []
    const entry: ConsoleLogs = {
      timestamp:
        typeof event.timestamp === 'number' ? event.timestamp : Date.now(),
      type,
      args,
      source: LOG_SOURCES.BROWSER
    }
    this.consoleLogs.push(entry)
    this.sendUpstream('consoleLogs', [entry])
  }

  handleNetworkRequestStarted(event: {
    request: {
      request: string
      url: string
      method: string
      headers?: {
        name: string
        value: { type?: string; value?: string } | string
      }[]
    }
    /** Which redirect hop this sends; 0 or absent for the request itself. */
    redirectCount?: number
    timestamp: number
  }) {
    try {
      this.#bidiNetworkObserved = true
      const { request, timestamp } = event
      const rowId = networkRowId(request.request, event.redirectCount)
      // Listed when sent, so a request the test outlives stays in the trace with no response.
      const row: NetworkRequest = {
        // Each hop of a redirect chain is a row of its own, even when it is sent in the same millisecond.
        id: `${timestamp}-${rowId}`,
        url: request.url,
        method: request.method,
        type: getRequestType(request.url),
        timestamp,
        startTime: performance.now(),
        wallTime: timestamp,
        requestHeaders: this.#flattenBidiHeaders(request.headers)
      }
      // Kept unmarked: the browser can still refuse a replayed answer.
      this.#pendingNetworkRequests.set(rowId, row)
      this.recordNetworkRequests([this.replayedRequests.mark(rowId, row)])
    } catch (err) {
      log.error(`handleNetworkRequestStarted error: ${err}`)
    }
  }

  #flattenBidiHeaders(
    headers:
      | {
          name: string
          value: { type?: string; value?: string } | string
        }[]
      | undefined
  ): Record<string, string> {
    const out: Record<string, string> = {}
    if (!headers) {
      return out
    }
    for (const h of headers) {
      const name = typeof h.name === 'string' ? h.name.toLowerCase() : ''
      const value =
        typeof h.value === 'string'
          ? h.value
          : typeof h.value === 'object' && h.value?.value
            ? h.value.value
            : ''
      if (name) {
        out[name] = value
      }
    }
    return out
  }

  handleNetworkResponseCompleted(event: {
    request: { request: string }
    /** Which redirect hop this answers; 0 or absent for the request itself. */
    redirectCount?: number
    response: {
      status?: number
      statusText?: string
      headers?: {
        name: string
        value: { type?: string; value?: string } | string
      }[]
      bytesReceived?: number
    }
    timestamp: number
  }) {
    // A finished hop can no longer fail, so its started answer is not needed.
    forgetStartedResponse(event, this.#startedResponses)
    try {
      const { request, response } = event
      const rowId = networkRowId(request.request, event.redirectCount)
      const sent = this.#pendingNetworkRequests.get(rowId)
      if (!sent) {
        return
      }
      this.#pendingNetworkRequests.delete(rowId)
      const responseHeaders = this.#flattenBidiHeaders(response.headers)
      // A response with no body type (a redirect, a 204, a CORS preflight) is
      // still a request the page made, so it is typed by its URL instead.
      const declared = responseHeaders['content-type']?.trim()
      const contentType = declared && declared !== '-' ? declared : undefined
      const endTime = performance.now()
      const networkRequest = this.replayedRequests.mark(rowId, {
        ...sent,
        status: response.status,
        statusText: response.statusText,
        type: getRequestType(sent.url, contentType),
        endTime,
        time: endTime - sent.startTime,
        responseHeaders,
        size: response.bytesReceived
      })
      this.recordNetworkRequests([networkRequest])
      return networkRequest
    } catch (err) {
      log.error(`handleNetworkResponseCompleted error: ${err}`)
      return undefined
    }
  }

  handleNetworkResponseStarted(event: unknown) {
    handleBidiResponseStarted(event, this.#startedResponses, (level, message) =>
      log[level](message)
    )
  }

  handleNetworkFetchError(event: {
    request: { request: string }
    redirectCount?: number
    errorText?: string
  }) {
    const rowId = networkRowId(event.request.request, event.redirectCount)
    const answered = this.#startedResponses.get(rowId)
    this.#startedResponses.delete(rowId)
    const sent = this.#pendingNetworkRequests.get(rowId)
    if (sent) {
      // Closed rather than left open, so the trace viewer shows the failed request.
      this.#pendingNetworkRequests.delete(rowId)
      const endTime = performance.now()
      const networkRequest = this.replayedRequests.mark(rowId, {
        ...sent,
        type: 'other',
        ...failedRowFields(sent.url, event.errorText ?? 'Failed', answered),
        endTime,
        time: endTime - sent.startTime
      })
      this.recordNetworkRequests([networkRequest])
    }
  }
}
