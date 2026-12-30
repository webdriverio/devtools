/**
 * Test management for the Selenium plugin — startTest/endTest,
 * startScenario/endScenario, lazy root-suite + test-manager creation, and the
 * pending-action buffer that holds calls made before the driver is built.
 *
 * Extracted from `index.ts` to keep that file under the file-size cap. The
 * plugin passes itself as a `TestManagementCtx` — a narrow interface
 * exposing only the fields and methods these helpers need.
 */

import logger from '@wdio/logger'
import { TestManager } from './helpers/testManager.js'
import { isRunnerless } from './helpers/runtime.js'
import { getCallSourceFromStack } from './helpers/utils.js'
import { DEFAULTS } from './constants.js'
import type { SessionCapturer } from './session.js'
import type { TestReporter } from './reporter.js'
import type { SuiteManager } from './helpers/suiteManager.js'
import type {
  DetectedRunner,
  ResolvedTestMeta,
  SuiteStats,
  TestStats
} from './types.js'
import { clearReadValues, type RetryTracker } from '@wdio/devtools-core'

const log = logger('@wdio/selenium-devtools:test-management')

export type PendingTestAction =
  | {
      kind: 'start'
      name: string
      meta: ResolvedTestMeta
      suiteName?: string
      suiteCallSource?: string
    }
  | { kind: 'end'; state: TestStats['state']; error?: string }

export interface PendingScenario {
  name: string
  file?: string
  callSource?: string
  featureName?: string
  featureCallSource?: string
}

export interface TestManagementCtx {
  readonly retryTracker: RetryTracker
  readonly testReporter: TestReporter | undefined
  readonly sessionCapturer: SessionCapturer | undefined
  suiteManager: SuiteManager | undefined
  testManager: TestManager | undefined
  testFilePath: string | undefined
  pendingTestActions: PendingTestAction[]
  pendingScenario: PendingScenario | null
}

export interface StartTestMeta {
  file?: string
  callSource?: string
  suiteName?: string
  suiteCallSource?: string
  /** Authoritative per-test retry index when the runner exposes one (Mocha). */
  attempt?: number
  fullTitle?: string
}

export interface StartScenarioMeta {
  file?: string
  callSource?: string
  featureName?: string
  featureCallSource?: string
}

/** Assemble a StartTestMeta from a runner hook's positional callback args. */
export function buildStartTestMeta(
  file?: string,
  callSource?: string,
  suiteName?: string,
  suiteCallSource?: string,
  attempt?: number,
  fullTitle?: string
): StartTestMeta {
  const meta: StartTestMeta = {}
  if (file) {
    meta.file = file
  }
  if (callSource) {
    meta.callSource = callSource
  }
  if (suiteName) {
    meta.suiteName = suiteName
  }
  if (suiteCallSource) {
    meta.suiteCallSource = suiteCallSource
  }
  if (typeof attempt === 'number') {
    meta.attempt = attempt
  }
  if (fullTitle) {
    meta.fullTitle = fullTitle
  }
  return meta
}

function resolveStartMeta(
  meta: StartTestMeta,
  file: string | undefined,
  callSource: string | undefined
): ResolvedTestMeta {
  const resolved: ResolvedTestMeta = {}
  if (file) {
    resolved.file = file
  }
  if (callSource) {
    resolved.callSource = callSource
  }
  if (typeof meta.attempt === 'number') {
    resolved.attempt = meta.attempt
  }
  if (meta.fullTitle) {
    resolved.fullTitle = meta.fullTitle
  }
  return resolved
}

export function startTest(
  ctx: TestManagementCtx,
  name: string,
  meta: StartTestMeta = {}
): void {
  clearReadValues()
  if (!ctx.testFilePath && meta.file) {
    ctx.testFilePath = meta.file
  }
  const stackInfo = getCallSourceFromStack()
  const file = meta.file || stackInfo.filePath
  const callSource = meta.callSource || stackInfo.callSource
  const resolvedMeta = resolveStartMeta(meta, file, callSource)
  if (!ctx.suiteManager || !ctx.testReporter) {
    ctx.pendingTestActions.push({
      kind: 'start',
      name,
      meta: resolvedMeta,
      suiteName: meta.suiteName,
      suiteCallSource: meta.suiteCallSource
    })
    return
  }

  ensureSuiteAndTestManager(
    ctx,
    meta.suiteName ?? DEFAULTS.SESSION_TITLE,
    meta.suiteCallSource,
    file
  )
  ctx.testManager!.endSessionTest()
  enterSuite(ctx.suiteManager, file, meta.suiteName, meta.suiteCallSource)
  ctx.testManager!.startMarkedTest(name, resolvedMeta)
  ctx.retryTracker.reset()
  ctx.sessionCapturer?.resetTestCapture()
  if (file) {
    ctx.sessionCapturer?.captureSource(file).catch(() => {})
  }
}

export function endTest(
  ctx: TestManagementCtx,
  state: TestStats['state'] = 'passed',
  error?: string
): void {
  if (!ctx.testManager) {
    ctx.pendingTestActions.push({ kind: 'end', state, error })
    return
  }
  ctx.testManager.endCurrent(state, error)
}

/** Cucumber scenario boundary — opens a sub-suite under the feature root. */
export function startScenario(
  ctx: TestManagementCtx,
  name: string,
  meta: StartScenarioMeta = {}
): void {
  clearReadValues()
  if (!ctx.suiteManager || !ctx.testReporter) {
    ctx.pendingScenario = { name, ...meta }
    return
  }
  ensureSuiteAndTestManager(
    ctx,
    meta.featureName ?? DEFAULTS.SESSION_TITLE,
    meta.featureCallSource,
    meta.file
  )
  // Not a take-over: a new session test in the scenario holds its Before-hook commands until the first step.
  ctx.testManager?.endSessionTest(false)
  enterSuite(
    ctx.suiteManager,
    meta.file,
    meta.featureName,
    meta.featureCallSource
  )
  // The dashboard's rerun payload forwards `featureFile` to the backend, which
  // strips `--name` and uses it as a positional arg for feature-level reruns.
  const root = ctx.suiteManager.getRootSuite()
  stampFeatureFile(ctx.testReporter, root, meta.file)
  const file = meta.file ?? root?.file ?? process.cwd()
  const scenario = ctx.suiteManager.startScenarioSuite(
    name,
    file,
    meta.callSource,
    meta.file
  )
  if (scenario) {
    ctx.testManager?.recordScenarioStart(scenario.uid, file)
  }
  ctx.retryTracker.reset()
  ctx.sessionCapturer?.resetTestCapture()
  if (meta.file) {
    ctx.sessionCapturer?.captureSource(meta.file).catch(() => {})
  }
}

export function endScenario(
  ctx: TestManagementCtx,
  state: TestStats['state'] = 'passed',
  error?: string
): void {
  if (!ctx.suiteManager) {
    return
  }
  const scenario = ctx.suiteManager.getCurrentParent()
  ctx.testManager?.endCurrent(state, error)
  ctx.suiteManager.endScenarioSuite(state)
  if (scenario && scenario !== ctx.suiteManager.getRootSuite()) {
    ctx.testManager?.recordScenarioOutcome(scenario.uid, state, error)
  }
  ctx.retryTracker.reset()
}

function stampFeatureFile(
  reporter: TestReporter,
  root: SuiteStats | null,
  featureFile: string | undefined
): void {
  if (root && featureFile && root.featureFile !== featureFile) {
    root.featureFile = featureFile
    reporter.updateSuites()
  }
}

/** A named suite gets its own root, kept per file; with only a call site, the root in progress takes it. */
function enterSuite(
  suiteManager: SuiteManager,
  file: string | undefined,
  title: string | undefined,
  callSource: string | undefined
): void {
  if (title) {
    suiteManager.enterRootSuite(
      file ?? suiteManager.getRootSuite()?.file ?? process.cwd(),
      title,
      callSource
    )
  } else if (callSource) {
    suiteManager.setRootSuiteTitle('', callSource)
  }
}

/** Lazy-create rootSuite + testManager so they take the real describe title. */
export function ensureSuiteAndTestManager(
  ctx: TestManagementCtx,
  title: string,
  callSource?: string,
  file?: string
): void {
  if (!ctx.suiteManager || !ctx.testReporter) {
    return
  }
  let rootSuite = ctx.suiteManager.getRootSuite()
  const created = !rootSuite
  if (!rootSuite) {
    const effectiveTitle = ctx.pendingScenario?.featureName ?? title
    rootSuite = ctx.suiteManager.getOrCreateRootSuite(
      ctx.pendingScenario?.file ?? file ?? process.cwd(),
      effectiveTitle
    )
    const cs = ctx.pendingScenario?.featureCallSource ?? callSource
    if (cs) {
      rootSuite.callSource = cs
    }
  }
  if (!ctx.testManager) {
    ctx.testManager = new TestManager(
      rootSuite,
      ctx.testReporter,
      ctx.suiteManager
    )
  }
  if (created && ctx.pendingScenario) {
    const p = ctx.pendingScenario
    ctx.pendingScenario = null
    const file = p.file ?? rootSuite.file
    stampFeatureFile(ctx.testReporter, rootSuite, p.file)
    const scenario = ctx.suiteManager.startScenarioSuite(
      p.name,
      file,
      p.callSource,
      p.file
    )
    if (scenario) {
      ctx.testManager?.recordScenarioStart(scenario.uid, file)
    }
    if (p.file) {
      ctx.sessionCapturer?.captureSource(p.file).catch(() => {})
    }
  }
}

/** Without a TestManager every command is dropped, so a plain script gets the session one. */
export function ensureRunnerlessTracking(
  ctx: TestManagementCtx,
  runner: DetectedRunner
): void {
  if (!ctx.testManager && isRunnerless(runner)) {
    ensureSuiteAndTestManager(ctx, DEFAULTS.SESSION_TITLE)
  }
}

/** Apply any startTest/endTest calls buffered before testManager existed. */
export function flushPendingTestActions(ctx: TestManagementCtx): void {
  if (ctx.pendingTestActions.length === 0) {
    return
  }
  for (const action of ctx.pendingTestActions) {
    if (action.kind === 'start') {
      ensureSuiteAndTestManager(
        ctx,
        action.suiteName ?? DEFAULTS.SESSION_TITLE,
        action.suiteCallSource,
        action.meta.file
      )
      if (!ctx.testManager || !ctx.suiteManager) {
        continue
      }
      ctx.testManager.endSessionTest()
      enterSuite(
        ctx.suiteManager,
        action.meta.file,
        action.suiteName,
        action.suiteCallSource
      )
      ctx.testManager.startMarkedTest(action.name, action.meta)
      if (action.meta.file) {
        ctx.sessionCapturer?.captureSource(action.meta.file).catch(() => {})
      }
    } else {
      ctx.testManager?.endCurrent(action.state, action.error)
    }
  }
  ctx.pendingTestActions = []
  void log
}
