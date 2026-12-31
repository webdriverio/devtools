import { execFileSync } from 'node:child_process'
import fs from 'node:fs'

import { runnerPid } from './sharedDashboard.js'

const RUNNER_ARGV_ENV = 'DEVTOOLS_SELENIUM_RUNNER_ARGV'

/** With Node's own flags, such as `--import tsx`, but not a debugger's: the runs would fight over its port. */
const ownArgv = (): string[] => [
  process.argv0,
  ...process.execArgv.filter((flag) => !flag.startsWith('--inspect')),
  ...process.argv.slice(1)
]

/** Leaves this process's arguments for the workers it may start, which inherit its environment. */
export function shareRunnerArgv(): void {
  if (runnerPid() === undefined) {
    process.env[RUNNER_ARGV_ENV] = JSON.stringify({
      pid: process.pid,
      argv: ownArgv()
    })
  }
}

function sharedArgv(pid: number): string[] | undefined {
  try {
    const shared = JSON.parse(process.env[RUNNER_ARGV_ENV] ?? '') as {
      pid: number
      argv: string[]
    }
    return shared.pid === pid ? shared.argv : undefined
  } catch {
    return undefined
  }
}

// Jest and Vitest load this package in their workers only, so the system is asked.
// shortcut: no answer on Windows, and `ps` loses the quotes around an argument with spaces; set `rerunCommand` there.
function argvOfProcess(pid: number): string[] | undefined {
  try {
    const argv =
      process.platform === 'linux'
        ? fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')
        : execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore']
          }).split(' ')
    const args = argv.map((arg) => arg.trim()).filter(Boolean)
    // A runner that renames its process, as Vitest does, no longer says how it was started.
    return args.slice(1).some((arg) => fs.existsSync(arg)) ? args : undefined
  } catch {
    return undefined
  }
}

// Read for every browser, and the answer never changes.
let asked: { argv: string[] | undefined } | undefined

/** The command line that started the run. A parallel run's worker has its own, which names the runner's worker script and reruns nothing. */
export function runnerArgv(): string[] | undefined {
  const pid = runnerPid()
  if (pid === undefined) {
    return ownArgv()
  }
  asked ??= { argv: sharedArgv(pid) ?? argvOfProcess(pid) }
  return asked.argv
}
