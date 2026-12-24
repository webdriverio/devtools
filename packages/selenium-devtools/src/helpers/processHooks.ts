import { closeDashboard } from './dashboardLauncher.js'
import { runnerPid } from './sharedDashboard.js'

/**
 * Minimal shape the process hooks need from the selenium plugin. Keeps this
 * helper from importing the plugin class (which would create a cycle).
 */
export interface ProcessHookPlugin {
  isReuse: boolean
  sessionCapturer?: { closeWebSocket: () => Promise<void>; cleanup: () => void }
  /** The tests are done and only the dashboard window holds the process. */
  isWaitingForClose?: () => boolean
  clearKeepAlive: () => void
  onSessionEnd: () => Promise<void>
}

/**
 * Close the worker WS, restore captures, close the detached Chrome dashboard
 * if this process opened one, and `process.exit(code)`.
 * Exported so the plugin can also call this when the dashboard disconnects
 * post-tests (see `setClientDisconnectedHandler`).
 */
export async function gracefulShutdown(
  plugin: ProcessHookPlugin,
  code: typeof process.exitCode,
  keepDashboard = false
): Promise<void> {
  try {
    plugin.clearKeepAlive()
    await plugin.sessionCapturer?.closeWebSocket()
    plugin.sessionCapturer?.cleanup()
    if (!keepDashboard) {
      closeDashboard()
    }
  } catch {
    /* best-effort */
  }
  process.exit(code)
}

/**
 * Wire up process-lifetime hooks for the selenium plugin:
 *  - `exit`/`beforeExit`: trigger idempotent session end + (on beforeExit,
 *    once it settles) close the worker WS so the event loop can drain.
 *  - `SIGINT`/`SIGTERM`: graceful shutdown — close WS, cleanup capture, and
 *    the detached Chrome dashboard THIS process opened.
 */
export function registerProcessHooks(plugin: ProcessHookPlugin): void {
  process.on('exit', () => {
    void plugin.onSessionEnd()
  })
  // Node re-emits beforeExit after the work this schedules; once is enough.
  let exiting = false
  process.on('beforeExit', () => {
    if (exiting) {
      return
    }
    exiting = true
    // The close waits for onSessionEnd, or it races the final suites update.
    void plugin
      .onSessionEnd()
      .then(() => plugin.sessionCapturer?.closeWebSocket())
  })
  let interruptCode: typeof process.exitCode
  process.on('SIGINT', () => {
    // Ctrl-C is how the waiting dashboard is meant to be closed, so the run keeps its own result then. A package manager sends the same one twice.
    interruptCode ??= plugin.isWaitingForClose?.()
      ? (process.exitCode ?? 0)
      : 130
    void gracefulShutdown(plugin, interruptCode)
  })
  process.on('SIGTERM', () => {
    // Vitest ends a worker this way once its files are done, and the run's dashboard outlives it.
    void gracefulShutdown(plugin, 143, runnerPid() !== undefined)
  })
}
