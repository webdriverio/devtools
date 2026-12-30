/**
 * Run-level lifecycle helpers for the Nightwatch plugin — reuse-mode setup,
 * DevTools-browser spawning, end-of-run summary, and the post-run "wait for
 * browser close" loop.
 *
 * Extracted from `index.ts` to keep that file under the file-size cap.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import logger from '@wdio/logger'
import {
  closeDashboardWindow,
  dashboardChromeArgs,
  errorMessage,
  findChromeBinary,
  planOf,
  resolveRunId,
  say
} from '@wdio/devtools-core'
import {
  REUSE_ENV,
  RUNNER_ENV,
  encodeInitialArgs,
  liveMcpLines,
  startsBackend
} from '@wdio/devtools-shared'
import {
  announceRunPlan,
  dashboardIsOpen,
  start,
  stop
} from '@wdio/devtools-backend'

import type { SessionCapturer } from './session.js'
import type { TestReporter } from './reporter.js'
import type { SuiteManager } from './helpers/suiteManager.js'
import type { TestManager } from './helpers/testManager.js'
import type {
  DevToolsMode,
  NightwatchBrowser,
  NightwatchCurrentTest
} from './types.js'
import { TIMING, PLUGIN_GLOBAL_KEY } from './constants.js'
import {
  captureNightwatchSelection,
  findFreePort,
  resolveNightwatchConfig
} from './helpers/utils.js'
import { onRunFiles } from './helpers/run-files.js'

const log = logger('@wdio/nightwatch-devtools:run-lifecycle')

/** The dashboard this run started, and the Chrome it opened for it, when it found one. */
export interface DashboardWindow {
  chrome?: ChildProcess
  /** Settles once no dashboard is open any more. */
  closed: Promise<void>
}

export interface RunLifecycleCtx {
  options: {
    hostname: string
    port: number
    mode?: DevToolsMode
    mcp?: boolean
  }
  readonly testReporter: TestReporter | undefined
  readonly suiteManager: SuiteManager | undefined
  readonly testManager: TestManager
  readonly sessionCapturer: SessionCapturer | undefined
  dashboard: DashboardWindow | undefined
  passCount: number
  failCount: number
  skipCount: number
  clearExecutionData(): void
}

export function handleReuseMode(ctx: RunLifecycleCtx): void {
  ctx.options.hostname = process.env[REUSE_ENV.HOST]!
  ctx.options.port = Number(process.env[REUSE_ENV.PORT])
  log.info(
    `♻  Reusing DevTools backend at ${ctx.options.hostname}:${ctx.options.port}`
  )
  // Clear execution data from the previous run when rerunning so test-name
  // caches and suites are fresh for the new run.
  if (ctx.testReporter) {
    ctx.clearExecutionData()
    ctx.passCount = 0
    ctx.failCount = 0
    ctx.skipCount = 0
    log.info('Cleared execution data for rerun')
  }
}

export interface PluginBeforeCtx extends RunLifecycleCtx {
  setConfigPath(v: string | undefined): void
  openDashboardAt(url: string, closed: Promise<void>): void
  handleReuse(): void
  // The plugin instance to assign to the global slot for cucumber hooks.
  plugin: unknown
}

export async function runPluginBefore(ctx: PluginBeforeCtx): Promise<void> {
  // Before any worker starts: they inherit it, so the backend keeps one run instead of one per worker.
  resolveRunId()
  // When relaunched by the DevTools UI rerun button, or in a test worker, the
  // backend is already running — skip startup and just connect the WebSocket.
  const isReuse =
    process.env[REUSE_ENV.REUSE] === '1' &&
    !!process.env[REUSE_ENV.HOST] &&
    !!process.env[REUSE_ENV.PORT]
  if (isReuse) {
    ctx.handleReuse()
  }
  const configPath = resolveNightwatchConfig()
  ctx.setConfigPath(configPath)
  if (configPath) {
    process.env[RUNNER_ENV.NIGHTWATCH_CONFIG] = configPath
    log.info(`✓ Config: ${configPath}`)
  } else {
    log.warn(
      'Could not find nightwatch config — test rerun will be unavailable'
    )
  }
  if (isReuse) {
    ;(globalThis as Record<string, unknown>)[PLUGIN_GLOBAL_KEY] = ctx.plugin
    return
  }
  try {
    // Modes without a backend skip port-bind and UI entirely — matches the WDIO
    // launcher gate. SessionCapturer construction in session-init also gates
    // its WS init off in those modes.
    const mode = ctx.options.mode ?? 'live'
    if (!startsBackend(mode)) {
      log.info(`${mode} mode — skipping backend port-bind and UI window`)
    } else {
      ctx.options.port = await findFreePort(
        ctx.options.port,
        ctx.options.hostname
      )
      // The backend runs in this process for the whole session, so a rerun child can never narrow it.
      const selection = captureNightwatchSelection()
      if (selection) {
        process.env[RUNNER_ENV.NIGHTWATCH_INITIAL_ARGS] =
          encodeInitialArgs(selection)
      } else {
        // An inherited value from the shell would otherwise scope Run all to someone else's selection.
        delete process.env[RUNNER_ENV.NIGHTWATCH_INITIAL_ARGS]
      }
      // A relative path in a flag (`--test tests/a.js`) resolves against the launch directory, not the config's.
      process.env[RUNNER_ENV.RUNNER_CWD] ??= process.cwd()
      log.info('🚀 Starting DevTools backend...')
      let markClosed = () => {}
      const closed = new Promise<void>((resolve) => (markClosed = resolve))
      const { port } = await start({
        ...ctx.options,
        idleExit: { afterMs: TIMING.DASHBOARD_RELOAD, onIdle: markClosed }
      })
      ctx.options.port = port
      process.env[REUSE_ENV.REUSE] = '1'
      process.env[REUSE_ENV.HOST] = ctx.options.hostname
      process.env[REUSE_ENV.PORT] = String(port)
      const url = `http://${ctx.options.hostname}:${ctx.options.port}`
      log.info(`✓ Backend started on port ${ctx.options.port}`)
      log.info(`  DevTools UI: ${url}`)
      // Written past the logger, so a log level cannot hide how to connect an AI.
      if (ctx.options.mcp) {
        process.stdout.write(
          `${liveMcpLines(ctx.options.hostname, ctx.options.port).join('\n')}\n`
        )
      }
      onRunFiles((files) => announceRunPlan(planOf(files)))
      ctx.openDashboardAt(url, closed)
    }
    ;(globalThis as Record<string, unknown>)[PLUGIN_GLOBAL_KEY] = ctx.plugin
  } catch (err) {
    log.error(`Failed to start backend: ${errorMessage(err)}`)
    throw err
  }
}

export function openDashboardWindow(
  ctx: RunLifecycleCtx,
  url: string,
  closed: Promise<void>
): void {
  ctx.dashboard = { closed }
  const chromeBin = findChromeBinary()
  if (!chromeBin) {
    log.warn(`Chrome not found. Please open the dashboard yourself: ${url}`)
    return
  }
  try {
    const profile = fs.mkdtempSync(
      path.join(os.tmpdir(), 'nightwatch-devtools-ui-')
    )
    const chrome = spawn(chromeBin, dashboardChromeArgs(profile, url), {
      stdio: 'ignore'
    })
    chrome.on('error', (err) =>
      log.error(`Failed to open the dashboard: ${err.message}. Open ${url}`)
    )
    // On exit rather than after the wait: Nightwatch ends the process itself on a Ctrl-C.
    process.once('exit', () => {
      chrome.kill()
      closeDashboardWindow(path.basename(profile))
    })
    ctx.dashboard = { chrome, closed }
  } catch (err) {
    log.error(`Failed to open the dashboard: ${errorMessage(err)}. Open ${url}`)
  }
}

export function finalizeAllSuites(
  ctx: RunLifecycleCtx,
  browser?: NightwatchBrowser
): void {
  const currentTest = browser?.currentTest as NightwatchCurrentTest | undefined
  const testcases = currentTest?.results?.testcases ?? {}
  for (const [, suite] of (
    ctx.suiteManager?.getAllSuites() ?? new Map()
  ).entries()) {
    // Each goes above what has not run, so the last one is added first.
    for (const title of ctx.testManager.unlistedTests(suite).reverse()) {
      ctx.suiteManager?.addTest(suite, title)
    }
    ctx.testManager.finalizeSuiteTests(suite, testcases)
    ctx.suiteManager?.finalizeSuite(suite)
  }
}

export function logRunSummary(ctx: RunLifecycleCtx): void {
  const summary = [
    ctx.passCount > 0 ? `${ctx.passCount} passed` : null,
    ctx.failCount > 0 ? `${ctx.failCount} failed` : null,
    ctx.skipCount > 0 ? `${ctx.skipCount} skipped` : null
  ]
    .filter(Boolean)
    .join('  ')
  log.info(`${ctx.failCount > 0 ? '❌' : '✅'} Tests complete!  ${summary}`)
  if (startsBackend(ctx.options.mode)) {
    log.info(
      `   DevTools UI: http://${ctx.options.hostname}:${ctx.options.port}`
    )
  }
}

/** Waits until the user closes the dashboard or presses Ctrl-C, then ends the run. */
export async function waitForDashboardClose(
  ctx: RunLifecycleCtx
): Promise<void> {
  if (!ctx.dashboard) {
    return
  }
  announceRunPlan({})
  const { chrome, closed } = ctx.dashboard
  // With no window of its own, it waits only for a dashboard the user opened.
  if (!chrome && !dashboardIsOpen()) {
    await stop()
    return
  }
  say('Tests are done. Close the dashboard window to finish.')
  process.once('exit', () => say('Dashboard closed.'))
  await new Promise<void>((resolve) => {
    // Not `once`: a package manager passes on a Ctrl-C the terminal already sent, and the second would then end the process half way.
    process.on('SIGINT', resolve)
    process.on('SIGTERM', resolve)
    // On macOS Chrome outlives its last window, so there only the backend knows.
    void closed.then(resolve)
    if (!chrome) {
      return
    }
    if (chrome.exitCode === null && chrome.signalCode === null) {
      chrome.once('exit', () => resolve())
    } else {
      resolve()
    }
  })
  await stop()
}
