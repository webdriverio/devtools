import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import logger from '@wdio/logger'
import {
  closeDashboardWindow,
  dashboardChromeArgs,
  dashboardLaunchCommand,
  errorMessage,
  findChromeBinary
} from '@wdio/devtools-core'
import { runDashboard } from './sharedDashboard.js'

const log = logger('@wdio/selenium-devtools:dashboardLauncher')

/**
 * Spawn a detached Chrome window pointed at the DevTools UI. `open` would
 * merge into an existing Chrome process and lose `--user-data-dir` isolation,
 * so we invoke the binary directly via a double-fork — the intermediate Node
 * process exits immediately and Chrome is reparented to launchd/init, so it
 * survives tree-kill by the test runner (vitest's worker pool, jest
 * --forceExit, mocha SIGINT). The unique user-data-dir is also used by
 * closeDashboard to end only THIS run's window.
 */
export interface OpenDashboardOptions {
  /** Open the window behind the current one. Safari delivers synthesized
   *  clicks only to its frontmost window, so a Safari session must keep it. */
  keepFocus?: boolean
}

/** Profile folder of the window this process opened; its name also marks that Chrome in the process list. */
let openedProfile: string | undefined

export const dashboardProfile = (): string | undefined => openedProfile

/** Closes the window this process or, for a runner, one of its workers opened, and no other run's. On macOS its Chrome outlives the window. */
export function closeDashboard(): void {
  const profile = openedProfile ?? runDashboard(process.pid)?.profile
  if (profile) {
    closeDashboardWindow(profile)
    openedProfile = undefined
  }
}

export function openDashboard(
  host: string,
  port: number,
  options: OpenDashboardOptions = {}
): boolean {
  const url = `http://${host}:${port}`
  const chromeBin = findChromeBinary()
  if (!chromeBin) {
    log.warn(`Chrome binary not found. Open manually: ${url}`)
    return false
  }

  const profile = `selenium-devtools-ui-${port}-${process.pid}-${Date.now()}`
  const userDataDir = path.join(os.tmpdir(), profile)

  log.info(`Chrome binary: ${chromeBin}`)
  log.info(`💡 Opening DevTools UI: ${url}`)
  const chromeArgs = dashboardChromeArgs(userDataDir, url)
  const launch = dashboardLaunchCommand(
    chromeBin,
    chromeArgs,
    options.keepFocus === true
  )
  try {
    const code =
      'require("child_process")' +
      `.spawn(${JSON.stringify(launch.command)}, ${JSON.stringify(launch.args)}, { detached: true, stdio: "ignore" }).unref()`
    const intermediate = spawn(process.execPath, ['-e', code], {
      detached: true,
      stdio: 'ignore'
    })
    intermediate.unref()
    openedProfile = profile
    intermediate.on('error', (err) => {
      log.warn(
        `Could not auto-open DevTools UI (${err.message}). Open manually: ${url}`
      )
    })
    return true
  } catch (err) {
    log.warn(
      `Could not auto-open DevTools UI (${errorMessage(err)}). Open manually: ${url}`
    )
    return false
  }
}
