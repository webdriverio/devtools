#!/usr/bin/env node
// CLI entry for `show-trace` (also exposed as the root `pnpm show-trace`
// script): lists the zips it was given, and those in the folders it was given,
// boots the backend in trace-serve mode to serve their bytes, and opens the
// player in the browser, which reads each zip itself.

import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { exitCleanlyOnSignal } from './exit-on-signal.js'
import { start } from './index.js'
import { collectTraceZips, traceRunFiles } from './trace-files.js'

const USAGE = `Usage: show-trace <trace.zip | folder>...

Opens a recorded trace.zip in the WebdriverIO Devtools player. Given several
zips, or a folder (such as a run with traceGranularity: 'test'), it lists every
zip found with its outcome and opens the one picked.`

function openBrowser(url: string): void {
  const platform = process.platform
  const command =
    platform === 'darwin' ? 'open' : platform === 'win32' ? 'cmd' : 'xdg-open'
  const args = platform === 'win32' ? ['/c', 'start', '', url] : [url]
  try {
    spawn(command, args, { stdio: 'ignore', detached: true }).unref()
  } catch {
    // Best-effort — the URL is already printed for manual opening.
  }
}

/** Serves the zips for the player to read: one opens directly, several are listed. */
async function serveTraces(args: readonly string[]): Promise<number> {
  const cwd = process.cwd()
  const zips = await collectTraceZips(args, cwd)
  if (zips.length === 0) {
    throw new Error(`No trace .zip found in ${args.join(', ')}`)
  }
  return (await start({ traceRun: traceRunFiles(zips, cwd) })).port
}

export async function showTrace(
  paths: string | readonly string[]
): Promise<void> {
  const port = await serveTraces(typeof paths === 'string' ? [paths] : paths)
  const url = `http://localhost:${port}`
  exitCleanlyOnSignal('\n  Trace player stopped.')
  console.log(
    `\n  Trace player running at ${url}\n  Press Ctrl+C to stop it.\n`
  )
  openBrowser(url)
}

/**
 * Full CLI entry — parse args, print help, run the player, handle errors. Shared
 * by the backend's own `show-trace` bin and the thin bins each adapter ships
 * (so `pnpm show-trace <zip>` works in a consumer project that installs the
 * adapter, where backend is only a transitive dependency).
 */
export async function runShowTraceCli(args: string[]): Promise<void> {
  const arg = args[0]
  if (!arg || arg === '-h' || arg === '--help') {
    console.log(USAGE)
    process.exit(arg ? 0 : 1)
  }
  try {
    await showTrace(args)
  } catch (error) {
    console.error(`Failed to open trace: ${(error as Error).message}`)
    process.exit(1)
  }
}

// Auto-run only when executed as the CLI entry — including via a
// node_modules/.bin symlink (argv[1] is the symlink, so compare realpaths) —
// but not when imported by an adapter's bin.
function invokedAsCli(): boolean {
  const entry = process.argv[1]
  if (!entry) {
    return false
  }
  try {
    return realpathSync(entry) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (invokedAsCli()) {
  void runShowTraceCli(process.argv.slice(2))
}
