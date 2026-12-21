/// <reference types="../../script/types.d.ts" />
import logger from '@wdio/logger'
import {
  clearReadValues,
  configureInputMasking,
  configureOrderRecording,
  configureSecretRedaction,
  stepMetadataUid,
  stopNetworkReplay,
  TestAttemptTracker,
  type CapturedAssert,
  type TraceArtifact
} from '@wdio/devtools-core'
import {
  wireSpecExpect,
  wireAssertCapture,
  type ExpectAssertion
} from './assert-capture.js'
import {
  cucumberScenarioUid,
  hookTestUid,
  isFailedResult,
  recordRetriedAttempt,
  stampTestState,
  type HookTest,
  type TestOutcomeResult
} from './test-metadata.js'
import {
  assertDevToolsMode,
  ignoredOptionsWarning,
  observesPage,
  type TestMetadataMap
} from '@wdio/devtools-shared'
import type { Services, Capabilities, Options, Reporters } from '@wdio/types'
import type { WebDriverCommands } from '@wdio/protocols'

import { TestReporter } from './reporter.js'
import { DevToolsAppLauncher } from './launcher.js'
import { type ServiceOptions, TraceType } from './types.js'
import {
  reportKeptSessionClean,
  resetReusedSession,
  resetsReusedSession
} from './reused-session.js'
import { runAsServiceWork } from './command-stack.js'
import { SessionRecorder } from './session-recorder.js'
import type { SessionCapturer } from './session.js'
import {
  isMultiremoteBrowser,
  isMultiremoteCapabilities,
  routeInstanceHooks
} from './multiremote.js'

export * from './types.js'
export const launcher = DevToolsAppLauncher

const log = logger('@wdio/devtools-service')

const DEFAULT_RECORDER_KEY = 'default'

interface OpenedSession {
  recorder: SessionRecorder
  instance: WebdriverIO.Browser
  instanceCaps: Capabilities.RequestedStandaloneCapabilities
}

export { setupForDevtools } from './standalone.js'

export default class DevToolsHookService implements Services.ServiceInstance {
  #testReporters: TestReporter[] = []
  #options: ServiceOptions
  #resetsReusedSession = false
  #recorders = new Map<string, SessionRecorder>()
  /** Set before the instances' hooks are swapped; from then on the service's own command and reload hooks are no-ops. */
  #multiremote = false

  constructor(
    serviceOptions: ServiceOptions = {},
    _capabilities?: unknown,
    config?: unknown
  ) {
    assertDevToolsMode(serviceOptions.mode)
    this.#options = serviceOptions
    this.#resetsReusedSession = resetsReusedSession(config)
    this.#applyOptions(serviceOptions)
    this.#recorders.set(DEFAULT_RECORDER_KEY, this.#createRecorder())
  }

  #createRecorder(): SessionRecorder {
    return new SessionRecorder({
      options: this.#options,
      testMetadata: this.#testMetadata,
      attemptTracker: this.#attemptTracker,
      artifacts: this.#artifacts,
      getCaptureType: () => this.captureType,
      getTestUid: () => this.#currentTestUid,
      getStepUid: () => this.#currentStepUid,
      getTestStartWallTime: () => this.#currentTestStartWallTime,
      emitsManifest: () =>
        this.#options.emitArtifactsManifest ?? this.#allureReporterConfigured
    })
  }

  /** Applies the masking and redaction options, and warns about any the run's mode ignores. */
  #applyOptions(options: ServiceOptions) {
    configureInputMasking(options)
    configureOrderRecording(options.recordOrder)
    for (const warning of configureSecretRedaction(
      options,
      process.env,
      (message) => log.warn(message)
    )) {
      log.warn(warning)
    }
    const policyWarning = ignoredOptionsWarning(options, options.mode)
    if (policyWarning) {
      log.warn(policyWarning)
    }
  }

  /** The first session's recorder; its capturer owns the worker socket, so worker-level frames go through it. */
  get #primary(): SessionRecorder {
    return this.#recorders.values().next().value!
  }

  /** The recorder whose session read an asserted value; the primary when none or several did. */
  #recorderFor({ owner }: CapturedAssert): SessionRecorder {
    for (const recorder of this.#recorders.values()) {
      if (owner !== undefined && recorder.capturer.sessionId === owner) {
        return recorder
      }
    }
    return this.#primary
  }

  /** Runs `fn` on every recorder concurrently; a single recorder's promise is returned as is, so its timing is unchanged. */
  #each(
    fn: (recorder: SessionRecorder) => Promise<void>,
    recorders: SessionRecorder[] = [...this.#recorders.values()]
  ): Promise<void> {
    return recorders.length === 1
      ? fn(recorders[0]!)
      : Promise.all(recorders.map(fn)).then(() => undefined)
  }

  /** Current test UID, set in beforeTest(), used by afterCommand() to tag commands. */
  #currentTestUid?: string
  /** Current Cucumber step UID, set in beforeStep(), used by afterCommand() to
   *  nest commands under the step in the trace group tree (C2). */
  #currentStepUid?: string
  /** Per-scenario step counter for stable, collision-free step uids. */
  #currentStepIndex = 0
  /** True when a reporter whose name contains "allure" is in the WDIO config (detected in
   *  beforeSession) — auto-enables the artifacts manifest even if the option
   *  isn't set, since session/spec-scoped Allure attach reads it. */
  #allureReporterConfigured = false

  /** Wall-clock ms at the current test's start, set in beforeTest/beforeScenario;
   *  the lower bound of that test's video frame window (per-test slicing). */
  #currentTestStartWallTime = 0

  /** Map of testUid → metadata for trace group events and per-spec partitioning. */
  #testMetadata: TestMetadataMap = new Map()

  /** Per-test attempt ledger. A specFileRetries rerun is a fresh worker, so its
   *  numbering starts at the attempt its runner reports (see TestReporter). */
  #attemptTracker = new TestAttemptTracker()

  /** Every trace/video artifact seen this run (retained or not), for the
   *  end-of-run artifacts manifest. Populated via the context's onArtifact. */
  #artifacts: TraceArtifact[] = []

  /**
   * allows to define the type of data being captured to hint the
   * devtools app which data to expect
   */
  captureType = TraceType.Testrunner

  async before(
    caps: Capabilities.W3CCapabilities,
    __: string[],
    browser: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser
  ) {
    if (this.#resetsReusedSession) {
      await runAsServiceWork(() =>
        resetReusedSession(browser as WebdriverIO.Browser)
      )
    }
    const sessions = await this.#openSessions(caps, browser)

    if (
      this.#options.captureAssertions !== false &&
      observesPage(this.#options.mode)
    ) {
      wireAssertCapture(
        (cmd) => this.#recorderFor(cmd).capturer,
        () => this.#currentTestUid
      )
    }
    this.#captureSpecExpect()

    await Promise.all(
      sessions.map(({ recorder, instance, instanceCaps }) =>
        recorder.start(instance, instanceCaps)
      )
    )
  }

  /** One recorder per browser; a multiremote run replaces the default one with a recorder per instance. */
  async #openSessions(
    caps: Capabilities.W3CCapabilities,
    browser: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser
  ): Promise<OpenedSession[]> {
    if (!isMultiremoteBrowser(browser)) {
      this.#primary.open(browser, caps)
      return [
        { recorder: this.#primary, instance: browser, instanceCaps: caps }
      ]
    }
    this.#multiremote = true
    await this.#each((recorder) => recorder.cleanup())
    this.#recorders.clear()
    let upstream: SessionCapturer | undefined
    return browser.instances.map((name) => {
      const instance = browser.getInstance(name)
      const instanceCaps =
        (isMultiremoteCapabilities(caps) && caps[name]?.capabilities) ||
        instance.requestedCapabilities
      const recorder = this.#createRecorder()
      this.#recorders.set(name, recorder)
      recorder.open(instance, instanceCaps, { instanceName: name, upstream })
      upstream ??= recorder.capturer
      routeInstanceHooks(instance, recorder)
      return { recorder, instance, instanceCaps }
    })
  }

  // The method signature is corrected to use W3CCapabilities
  beforeSession(
    config: Options.Testrunner,
    _capabilities: Capabilities.W3CCapabilities
  ) {
    if ('reporters' in config) {
      // Detect the Allure reporter (before we append our own) so the artifacts
      // manifest auto-enables for session/spec-scoped Allure attach.
      this.#allureReporterConfigured = (config.reporters || []).some((r) => {
        const name = Array.isArray(r) ? r[0] : r
        return typeof name === 'string' && name.includes('allure')
      })
      const self = this
      config.reporters = [
        ...(config.reporters || []),
        /**
         * class wrapper to make sure we can access the reporter instance
         */
        class DevToolsReporter extends TestReporter {
          constructor(options: Reporters.Options) {
            super(
              options,
              (upstreamData) =>
                self.#primary.capturer.sendUpstream('suites', upstreamData),
              (location: string) => {
                for (const recorder of self.#recorders.values()) {
                  recorder.capturer.ensureSourceLoaded(location)
                }
              },
              (test) =>
                recordRetriedAttempt(self.#attemptTracker, self.#testMetadata, {
                  retried: test,
                  current: self.#currentTestUid
                }),
              (attempt: number) =>
                self.#attemptTracker.startNumberingAt(attempt)
            )
            self.#testReporters.push(this)
          }
        }
      ]
    }
  }

  /** Cucumber hook: records feature-file boundaries and tags commands with a stable testUid. */
  beforeScenario(world?: {
    pickle?: { uri?: string; name?: string; astNodeIds?: readonly string[] }
  }) {
    this.resetStack()
    this.#captureSpecExpect()
    this.#currentTestStartWallTime = Date.now()
    for (const recorder of this.#recorders.values()) {
      recorder.beginTest()
    }
    this.#currentStepIndex = 0
    this.#currentStepUid = undefined

    const featureFile = world?.pickle?.uri
    const scenarioName = world?.pickle?.name
    // Derived before recording the boundary so `test` granularity keys the
    // slice on the same uid the metadata map uses.
    const uid =
      featureFile && scenarioName
        ? cucumberScenarioUid(
            featureFile,
            scenarioName,
            world?.pickle?.astNodeIds
          )
        : undefined

    this.#recordBoundary(featureFile, uid)

    // ── Test identity for command tagging ──
    if (uid && scenarioName && featureFile) {
      this.#currentTestUid = uid
      this.#attemptTracker.recordStart(uid, featureFile)
      this.#testMetadata.set(uid, {
        title: scenarioName,
        specFile: featureFile,
        startTime: Date.now()
      })
    }
  }

  /** Mocha/Jasmine hook: the beforeScenario equivalent for file-based specs. */
  beforeTest(test?: HookTest, context?: unknown) {
    this.resetStack()
    this.#captureSpecExpect()
    this.#currentTestStartWallTime = Date.now()
    for (const recorder of this.#recorders.values()) {
      recorder.beginTest()
    }

    // Derived before the boundary so `test` granularity keys the slice on the metadata-map uid.
    const testTitle = test?.fullTitle || test?.title
    const uid = hookTestUid(test, context)

    this.#recordBoundary(test?.file, uid)

    if (uid && testTitle) {
      this.#currentTestUid = uid
      this.#attemptTracker.recordStart(uid, test?.file)
      this.#testMetadata.set(uid, {
        title: testTitle,
        specFile: test?.file ?? '',
        startTime: Date.now()
      })
    }
  }

  #recordBoundary(specFile: string | undefined, uid: string | undefined) {
    for (const recorder of this.#recorders.values()) {
      recorder.recordBoundary(specFile, uid)
    }
  }
  // Tag the scenario's commands with a stable per-step uid so the trace nests
  // them under the step (Scenario→Step; no feature ancestry is recorded). The uid combines the scenario
  // uid with a per-scenario counter, so repeated step text can't collide.
  beforeStep(step?: { text?: string; keyword?: string }) {
    if (!this.#currentTestUid) {
      return
    }
    this.#currentStepIndex += 1
    const uid = stepMetadataUid(this.#currentTestUid, this.#currentStepIndex)
    const title =
      [step?.keyword, step?.text].filter(Boolean).join('').trim() ||
      `Step ${this.#currentStepIndex}`
    this.#currentStepUid = uid
    this.#testMetadata.set(uid, {
      title,
      specFile: this.#testMetadata.get(this.#currentTestUid)?.specFile ?? ''
    })
  }

  // afterStep fires right after each step, so the failing assertion lands next
  // to the step's actions rather than after reloadSession at scenario end.
  async afterStep(
    step?: { id?: string },
    scenario?: { steps?: readonly { id?: string }[] },
    result?: { error?: unknown; passed?: boolean }
  ) {
    const endedAt = Date.now()
    // Before the step is cleared, so a plain-value matcher's row nests in its step.
    await this.#settleFailure(result?.error, endedAt)
    this.#currentStepUid = undefined
    // Cucumber runs AfterStep hooks before the user's After hooks, which can end
    // or reload the session, so the page the scenario ended on is captured here:
    // at its last step, or at a failed one, after which the rest are skipped.
    const steps = scenario?.steps
    const lastStep =
      step?.id !== undefined && steps?.[steps.length - 1]?.id === step.id
    if (lastStep || result?.error !== undefined || result?.passed === false) {
      await this.#each((recorder) => recorder.finalizePerScenario())
    }
  }

  /** Stamp final state + the tracker's 0-based attempt onto the test's metadata
   *  entry, so the entry and the manifest's attempt record name the same attempt. */
  #stampOutcome(
    uid: string,
    result: TestOutcomeResult | undefined,
    endTime: number
  ): void {
    const attempt = this.#attemptTracker.attemptFor(uid)
    stampTestState(this.#testMetadata, uid, result, attempt, endTime)
    // Feed the per-attempt ledger so session/spec retention sees this attempt's
    // real outcome, not just the final state that overwrites #testMetadata.
    const metadata = this.#testMetadata.get(uid)
    this.#attemptTracker.recordOutcome(
      uid,
      metadata?.state,
      metadata?.error,
      endTime
    )
  }

  async afterScenario(
    world?: {
      pickle?: { uri?: string; name?: string; astNodeIds?: readonly string[] }
    },
    result?: TestOutcomeResult
  ) {
    // Read before the hook settle below, which is the service's teardown, not the scenario's.
    const endTime = Date.now()
    await this.#each((recorder) => recorder.endTest())
    await this.#primary.sendReplayReport()
    await this.#each((recorder) =>
      recorder.closeOpenRows(result?.error, endTime)
    )
    const { uri, name, astNodeIds } = world?.pickle ?? {}
    const uid =
      uri && name ? cucumberScenarioUid(uri, name, astNodeIds) : undefined
    if (uid) {
      // WDIO's cucumber result.duration is only the nanos field of the worst step's
      // Duration (seconds dropped), not the scenario's span, so wall time stands in.
      this.#stampOutcome(
        uid,
        result && { ...result, duration: undefined },
        endTime
      )
    }
    await this.#finishTest(uid, isFailedResult(result))
  }

  async afterTest(
    test?: HookTest,
    context?: unknown,
    result?: TestOutcomeResult
  ) {
    const endTime = Date.now()
    await this.#each((recorder) => recorder.endTest())
    await this.#primary.sendReplayReport()
    await this.#settleFailure(result?.error, endTime)
    const uid = hookTestUid(test, context)
    if (uid) {
      this.#stampOutcome(uid, result, endTime)
    }
    await this.#finishTest(uid, isFailedResult(result))
  }

  /** Closes each recorder's open rows, then marks the failure on each recorder that already wrote its row, so no other session adds a second. */
  async #settleFailure(error: unknown, endedAt: number): Promise<void> {
    const owners = [...this.#recorders.values()].filter((recorder) =>
      recorder.hasRecordedFailure(error)
    )
    const ownsAll = owners.length === 0
    await this.#each(async (recorder) => {
      await recorder.closeOpenRows(error, endedAt)
      await recorder.handleOutcome(error, ownsAll || owners.includes(recorder))
    })
  }

  #finishTest(uid: string | undefined, failed: boolean): Promise<void> {
    return this.#each(async (recorder) => {
      await recorder.finalizePerScenario()
      await recorder.emitTestArtifacts(uid, failed)
    })
  }

  #captureSpecExpect() {
    wireSpecExpect(this.#options, (cmd) =>
      this.#recorderFor(cmd).recordPlainMatcher(cmd)
    )
  }

  /** expect-webdriverio matcher hooks — every recorder arms the matcher; afterAssertion picks which ones write its row. */
  beforeAssertion(params: {
    matcherName: string
    expectedValue?: unknown
  }): Promise<void> {
    return this.#each((recorder) => recorder.beforeAssertion(params))
  }

  /** expect-webdriverio names no subject, so the row goes to the sessions the matcher ran commands on, else to the primary. */
  afterAssertion(params: ExpectAssertion): Promise<void> {
    const recorders = [...this.#recorders.values()]
    const ran = recorders.filter((recorder) => recorder.assertionRanCommand)
    const owners = ran.length > 0 ? ran : [this.#primary]
    for (const recorder of recorders) {
      if (!owners.includes(recorder)) {
        recorder.discardAssertion()
      }
    }
    return this.#each((recorder) => recorder.afterAssertion(params), owners)
  }

  private resetStack() {
    for (const recorder of this.#recorders.values()) {
      recorder.resetStack()
    }
    clearReadValues()
  }

  // Not `async`, so the hook settles exactly when the recorder's does.
  beforeCommand(command: string, args: string[]): Promise<void> {
    if (this.#multiremote) {
      return Promise.resolve()
    }
    return this.#primary.beforeCommand(
      command,
      args,
      DevToolsHookService.prototype.beforeCommand
    )
  }

  afterCommand(
    command: keyof WebDriverCommands,
    args: unknown[],
    result: unknown,
    error?: Error
  ) {
    if (this.#multiremote) {
      return Promise.resolve()
    }
    return this.#primary.afterCommand(command, args, result, error)
  }

  /**
   * after hook is triggered at the end of every worker session, therefore
   * we can use it to write all trace information to a file. `trace` mode
   * writes the shareable trace.zip (opened via `pnpm show-trace`); `live`
   * mode streams to the dashboard over WS and persists nothing to disk.
   */
  async after() {
    const recorders = [...this.#recorders.values()].filter(
      (recorder) => recorder.browser !== undefined
    )
    if (recorders.length === 0) {
      return
    }
    await this.#each((recorder) => recorder.finalizeSession(), recorders)
    // A kept session (watch mode, warm reruns) outlives this worker; an intercept left on it would hold the next run's requests.
    await stopNetworkReplay((level, message) => log[level](message))
    await this.#each((recorder) => recorder.cleanup(), recorders)
    this.#announceTraces()
    // Last, once everything above has cleaned up: a kept session is reused only after a run that got here.
    await reportKeptSessionClean()
  }

  /** WDIO configs usually run at `logLevel: 'warn'`, hiding core's info line; printed after cleanup so it never lands in a trace's console. */
  #announceTraces() {
    for (const { kind, path, retained } of this.#artifacts) {
      if (kind === 'trace' && retained && path) {
        process.stdout.write(`DevTools trace saved to ${path}\n`)
      }
    }
  }

  // WDIO's hook shape; the new id is read off the browser, which reloadSession has already updated.
  async onReload(oldSessionId: string, _newSessionId: string) {
    if (this.#multiremote) {
      return
    }
    await this.#primary.onReload(oldSessionId)
  }
}
