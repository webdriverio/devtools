#!/usr/bin/env node
// CLI entry for `show-trace` (also exposed as the root `pnpm show-trace`
// script): lists the zips it was given, and those in the folders it was given,
// boots the backend in trace-serve mode to serve their bytes, and opens the
// player in the browser, which reads each zip itself.

import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

import { exitCleanlyOnSignal } from './exit-on-signal.js'
import { start } from './index.js'
import { collectTraceZips, commonFolder, traceRunFiles } from './trace-files.js'
import { writeTraceReport } from './trace-report.js'

const USAGE = `Usage: show-trace <trace.zip | folder>... [--html <file>]

Opens a recorded trace.zip in the WebdriverIO Devtools player. Given several
zips, or a folder (such as a run with traceGranularity: 'test'), it lists every
zip found with its outcome and opens the one picked.

  --html <file>  Write the player and the traces into one HTML file instead,
                 to attach to a CI run or send: it opens in any browser with no
                 server and no install.
  -h, --help     Print this help.`

const BYTES_PER_MB = 1_000_000
/** Past this a browser is slow to open the file. */
const LARGE_REPORT_MB = 200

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

async function zipsIn(args: readonly string[]): Promise<string[]> {
  const zips = await collectTraceZips(args, process.cwd())
  if (zips.length === 0) {
    throw new Error(`No trace .zip found in ${args.join(', ')}`)
  }
  return zips
}

export async function showTrace(
  paths: string | readonly string[]
): Promise<void> {
  // Served for the player to read: one opens directly, several are listed.
  const zips = await zipsIn(typeof paths === 'string' ? [paths] : paths)
  const traceRun = traceRunFiles(zips, process.cwd())
  const { port } = await start({ traceRun })
  const url = `http://localhost:${port}`
  exitCleanlyOnSignal('\n  Trace player stopped.')
  console.log(
    `\n  Trace player running at ${url}\n  Press Ctrl+C to stop it.\n`
  )
  openBrowser(url)
}

async function writeReport(
  paths: readonly string[],
  file: string
): Promise<void> {
  // `--html a.zip b.zip` reads as a flag, and would replace the first trace.
  if (/\.zip$/i.test(file)) {
    throw new Error(
      `${file} is a trace, not a place for the report. Use --html <file>, such as --html report.html`
    )
  }
  const zips = await zipsIn(paths)
  const traces = traceRunFiles(zips, commonFolder(zips))
  const bytes = await writeTraceReport(traces, file)
  const megabytes = bytes / BYTES_PER_MB
  console.log(
    `Wrote ${file} (${traces.length} trace${traces.length === 1 ? '' : 's'}, ${megabytes.toFixed(1)} MB)`
  )
  if (megabytes > LARGE_REPORT_MB) {
    console.log(
      'A file this large opens slowly. Give only the failed traces to make it smaller.'
    )
  }
}

/**
 * Full CLI entry — parse args, print help, run the player, handle errors. Shared
 * by the backend's own `show-trace` bin and the thin bins each adapter ships
 * (so `pnpm show-trace <zip>` works in a consumer project that installs the
 * adapter, where backend is only a transitive dependency).
 */
export async function runShowTraceCli(args: string[]): Promise<void> {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        html: { type: 'string' }
      }
    })
    if (values.help || positionals.length === 0) {
      console.log(USAGE)
      process.exit(values.help ? 0 : 1)
    }
    await (values.html === undefined
      ? showTrace(positionals)
      : writeReport(positionals, values.html))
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
