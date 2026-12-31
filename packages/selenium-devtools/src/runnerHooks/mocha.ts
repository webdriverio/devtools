import logger from '@wdio/logger'
import { errorMessage } from '@wdio/devtools-core'
import { findTestLineInFile } from '../helpers/utils.js'
import { runnerPid } from '../helpers/sharedDashboard.js'
import { RUN_END_TIMEOUT_MS } from '../constants.js'
import { reportRunComplete, type RunCounters } from './run-summary.js'
import { shareFromEnv, type RunPlanWsPayload } from '@wdio/devtools-shared'
import type {
  MochaRootHooks,
  MochaSuiteCtx,
  MochaTestCtx,
  RunnerHookCallbacks
} from '../types.js'

const log = logger('@wdio/selenium-devtools:runnerHooks:mocha')

type MochaGlobals = {
  beforeEach?: (fn: (this: { currentTest?: MochaTestCtx }) => void) => void
  afterEach?: (
    fn: (this: { currentTest?: MochaTestCtx }) => void | Promise<void>
  ) => void
  before?: (fn: MochaRootHooks['beforeAll']) => void
  after?: (fn: MochaRootHooks['afterAll']) => void
}

export function buildMochaRootHooks(
  callbacks: RunnerHookCallbacks
): MochaRootHooks {
  const counters: RunCounters = {
    runStartTs: 0,
    started: 0,
    passed: 0,
    failed: 0,
    pending: 0
  }
  return {
    beforeAll: function () {
      // A worker of `mocha --parallel` starts here again for each of its files.
      Object.assign(counters, {
        runStartTs: Date.now(),
        started: 0,
        passed: 0,
        failed: 0,
        pending: 0
      })
      log.info('🧪 Test run starting')
      const root = (this as { test?: { parent?: MochaSuiteCtx } } | undefined)
        ?.test?.parent
      keepShare(root)
      const plan = planOfTree(root)
      if (plan) {
        callbacks.onRunStart?.(plan)
      }
    },
    afterAll: makeMochaRunEnd(counters, callbacks),
    beforeEach: makeMochaBeforeEach(counters, callbacks),
    afterEach: makeMochaAfterEach(counters, callbacks)
  }
}

/** Leaves this process of a parallel Run all its share of the suites. Mocha reads the tree after this hook, and a filter of the run's own still applies. */
function keepShare(root: MochaSuiteCtx | undefined): void {
  const share = shareFromEnv(process.env)
  if (!share || !root || root.parent) {
    return
  }
  root.suites = root.suites?.filter((_, i) => i % share.of === share.index)
  if (share.index > 0) {
    root.tests = []
  }
}

const FILTER_FLAG = /^(-[gfi]|--(grep|fgrep|invert))(=|$)/

/** Mocha has loaded every file by its first hook; undefined where a filter, or a worker's one file, is not the whole run. */
function planOfTree(
  root: MochaSuiteCtx | undefined
): RunPlanWsPayload | undefined {
  if (
    !root?.eachTest ||
    runnerPid() !== undefined ||
    process.argv.some((arg) => FILTER_FLAG.test(arg))
  ) {
    return undefined
  }
  const files: Record<string, number> = {}
  root.eachTest(({ file = '' }) => {
    files[file] = (files[file] ?? 0) + 1
  })
  return { files }
}

function makeMochaRunEnd(
  counters: RunCounters,
  callbacks: RunnerHookCallbacks
): MochaRootHooks['afterAll'] {
  return function () {
    this?.timeout?.(RUN_END_TIMEOUT_MS)
    return reportRunComplete(counters, callbacks, log)
  }
}

function resolveCallSource(
  file: string | undefined,
  title: string,
  kind?: 'suite'
): string | undefined {
  if (!file) {
    return undefined
  }
  const line = findTestLineInFile(file, title, kind)
  return line ? `${file}:${line}` : `${file}:0`
}

/** The top-level describe, which a rerun's grep of the root suite matches; mocha's own root has an empty title. */
function outermostSuiteTitle(
  suite: MochaSuiteCtx | undefined
): string | undefined {
  let top = suite
  while (top?.parent?.title) {
    top = top.parent
  }
  return top?.title || undefined
}

function makeMochaBeforeEach(
  counters: RunCounters,
  callbacks: RunnerHookCallbacks
): (this: { currentTest?: MochaTestCtx }) => void {
  return function (this: { currentTest?: MochaTestCtx }) {
    if (counters.runStartTs === 0) {
      counters.runStartTs = Date.now()
    }
    const test = this?.currentTest
    if (!test?.title) {
      return
    }
    log.info(`▶ Test: "${test.title}"`)
    counters.started++
    const parentTitle = outermostSuiteTitle(test.parent)
    callbacks.onTestStart(
      test.title,
      test.file,
      resolveCallSource(test.file, test.title),
      parentTitle,
      parentTitle
        ? resolveCallSource(test.file, parentTitle, 'suite')
        : undefined,
      typeof test._currentRetry === 'number' ? test._currentRetry : undefined,
      test.fullTitle?.()
    )
  }
}

function resolveMochaState(
  test: MochaTestCtx | undefined
): 'passed' | 'failed' | 'pending' {
  if (test?.state === 'failed') {
    return 'failed'
  }
  if (test?.state === 'pending') {
    return 'pending'
  }
  // Mocha leaves state unset on an attempt it is about to retry.
  if (
    test &&
    test.state === undefined &&
    (test._retries ?? -1) > (test._currentRetry ?? 0)
  ) {
    return 'failed'
  }
  return 'passed'
}

function makeMochaAfterEach(
  counters: RunCounters,
  callbacks: RunnerHookCallbacks
): (this: { currentTest?: MochaTestCtx }) => Promise<void> {
  // Async so mocha awaits the per-test artifact emit while the test is still
  // open — a fire-and-forget attach would land after allure closed the test.
  return async function (this: { currentTest?: MochaTestCtx }) {
    const test = this?.currentTest
    const state = resolveMochaState(test)
    const icon = state === 'passed' ? '✓' : state === 'failed' ? '✗' : '○'
    const duration =
      typeof test?.duration === 'number' ? ` (${test.duration}ms)` : ''
    log.info(`${icon} Test: "${test?.title ?? 'unknown'}"${duration}`)
    if (state === 'passed') {
      counters.passed++
    } else if (state === 'failed') {
      counters.failed++
    } else {
      counters.pending++
    }
    await callbacks.onTestEnd(state, test?.err?.message)
  }
}

// Use beforeEach/afterEach — wrapping `it()` breaks `it.skip` / `it.only`.
export function tryRegisterMochaHooks(callbacks: RunnerHookCallbacks): boolean {
  // Double-cast: built-in `globalThis` lacks the mocha globals; kept local
  // (not `declare global`) so consumers don't get them as ambient types.
  const g = globalThis as unknown as MochaGlobals
  if (typeof g.beforeEach !== 'function' || typeof g.afterEach !== 'function') {
    return false
  }
  const hooks = buildMochaRootHooks(callbacks)
  try {
    if (typeof g.before === 'function' && typeof g.after === 'function') {
      g.before(hooks.beforeAll)
      g.after(hooks.afterAll)
    }
    g.beforeEach(hooks.beforeEach)
    g.afterEach(hooks.afterEach)
    log.info(
      '✓ Mocha hooks registered — startTest/endTest will fire automatically per it()'
    )
    return true
  } catch (err) {
    log.warn(`Failed to register mocha hooks: ${errorMessage(err)}`)
    return false
  }
}
