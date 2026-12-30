import type { ChildProcess } from 'node:child_process'
import kill from 'tree-kill'
import logger from '@wdio/logger'
import { DEFAULT_PARALLEL, type RunnerRequestBody } from '@wdio/devtools-shared'

const log = logger('@wdio/devtools-runner')

/** SIGTERM, then SIGKILL after 1s: Jest swallows SIGTERM and keeps running until the current test resolves. */
export function killTree(child: ChildProcess): void {
  const { pid } = child
  if (!pid) {
    return
  }
  kill(pid, 'SIGTERM', (err) => {
    if (err) {
      kill(pid, 'SIGKILL')
    }
  })
  const sigkillTimer = setTimeout(() => kill(pid, 'SIGKILL'), 1000)
  // Cancelled on a clean exit, as the PID slot may have been recycled.
  child.once('close', () => clearTimeout(sigkillTimer))
}

export const exitOf = (
  code: number | null,
  signal: NodeJS.Signals | null
): string => (signal ? `signal ${signal}` : `exit code ${code}`)

/** What one process of a run is started for; `share` is its part of Run all (`REUSE_ENV.SHARE`). */
export type LaunchEntry = RunnerRequestBody & { share?: string }

/** Reruns of several suites, up to a limit at once. Each entry of a suite is a process of its own, one after the other. */
export class RerunLanes {
  #children = new Set<ChildProcess>()
  #stopped = false
  #waiting: LaunchEntry[][]
  #spawn: (entry: LaunchEntry) => ChildProcess

  constructor(
    groups: readonly LaunchEntry[][],
    spawn: (entry: LaunchEntry) => ChildProcess
  ) {
    this.#waiting = groups.map((group) => [...group])
    this.#spawn = spawn
  }

  /** Settles once every entry has run, or the ones running when it was stopped have ended, and says how the last one did. */
  async run(limit = DEFAULT_PARALLEL): Promise<string> {
    let last = ''
    await Promise.all(
      Array.from(
        { length: Math.min(limit, this.#waiting.length) },
        async () => {
          for (let group; (group = this.#waiting.shift());) {
            for (let entry; (entry = group.shift());) {
              last = await this.#runEntry(entry)
            }
          }
        }
      )
    )
    return last
  }

  stop(): void {
    this.#stopped = true
    this.#children.forEach(killTree)
  }

  async #runEntry(entry: LaunchEntry): Promise<string> {
    if (this.#stopped) {
      return 'stopped'
    }
    let child: ChildProcess
    try {
      child = this.#spawn(entry)
    } catch (error) {
      return failed(entry, error as Error)
    }
    this.#children.add(child)
    const exit = await new Promise<string>((resolve) => {
      child.once('close', (code, signal) => resolve(exitOf(code, signal)))
      child.once('error', (error) => resolve(failed(entry, error)))
    })
    this.#children.delete(child)
    return exit
  }
}

function failed(entry: RunnerRequestBody, error: Error): string {
  log.error(`Rerun of ${entry.uid} failed to start: ${error.message}`)
  return error.message
}
