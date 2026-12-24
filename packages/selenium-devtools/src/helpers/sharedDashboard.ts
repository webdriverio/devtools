// One dashboard for the workers of a parallel run. No runner hands anything from
// one worker to the next, so the first to start leaves the dashboard's address in
// a file named after the runner's process, and the others join it there.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isMainThread } from 'node:worker_threads'

export interface SharedDashboard {
  port: number
  /** Workers that sent ids of their own would each read as a new run. */
  runId: string
  /** Profile folder of the dashboard's window. */
  profile?: string
}

/** Set by Mocha `--parallel`, Jest, Vitest and Cucumber `--parallel`, in that order. */
const WORKER_ENVS = [
  'MOCHA_WORKER_ID',
  'JEST_WORKER_ID',
  'VITEST_POOL_ID',
  'CUCUMBER_WORKER_ID'
]
const POLL_MS = 100
/** Long enough for a dashboard on a busy machine; nothing listens at the port of one that is gone. */
const ANSWER_MS = 5000

/** The process whose workers share a dashboard, or undefined outside a worker. Jest names a worker in band too, where there is no parent to speak to. */
export function runnerPid(
  env: NodeJS.ProcessEnv = process.env,
  mainThread = isMainThread
): number | undefined {
  if (!WORKER_ENVS.some((name) => env[name])) {
    return undefined
  }
  if (!mainThread) {
    return process.pid
  }
  return process.send ? process.ppid : undefined
}

/**
 * The folder the files are in: this user's own, since whoever writes one names
 * the port a run's workers report to.
 */
function ownFolder(): string {
  const uid = process.getuid?.()
  const folder = path.join(os.tmpdir(), `wdio-devtools-${uid ?? 'runs'}`)
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const { mode, uid: owner } = fs.lstatSync(folder)
  if (uid !== undefined && (owner !== uid || (mode & 0o170077) !== 0o040000)) {
    throw new Error(`${folder} is not a folder of this user alone`)
  }
  return folder
}

/** A runner's `nth` file. One whose dashboard is gone is followed by another and never replaced, so no worker removes what another just claimed. */
const fileOf = (folder: string, runner: number, nth: number): string =>
  path.join(folder, `run-${runner}-${nth}.json`)

/** The dashboard the workers of the runner `pid` shared last, for as long as its backend runs. */
export function runDashboard(pid: number): SharedDashboard | undefined {
  try {
    const folder = ownFolder()
    return fs
      .readdirSync(folder)
      .filter((name) => name.startsWith(`run-${pid}-`))
      .map((name) => path.join(folder, name))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
      .map(readSharedDashboard)
      .find(Boolean)
  } catch {
    return undefined
  }
}

/** The dashboard shared under `file`, or undefined where there is none or it is still starting. */
export function readSharedDashboard(file: string): SharedDashboard | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as SharedDashboard
  } catch {
    return undefined
  }
}

/** Renamed into place, so no worker reads half of it. */
export function publishSharedDashboard(
  file: string,
  dashboard: SharedDashboard
): void {
  const written = `${file}.${process.pid}`
  fs.writeFileSync(written, JSON.stringify(dashboard))
  fs.renameSync(written, file)
}

export function forgetSharedDashboard(file: string): void {
  fs.rmSync(file, { force: true })
}

/** Asked rather than told by the port being taken: another process can hold it for a moment, to see whether it is free. */
const answers = (port: number, hostname: string): Promise<boolean> =>
  fetch(`http://${hostname}:${port}/`, {
    method: 'HEAD',
    signal: AbortSignal.timeout(ANSWER_MS)
  }).then(
    () => true,
    () => false
  )

function claim(file: string): boolean {
  try {
    fs.writeFileSync(file, '', { flag: 'wx' })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false
    }
    throw error
  }
}

/**
 * The dashboard to join, or the file to publish it in when this worker is the
 * one to start it. A file left by a runner that had the same process id names a
 * dashboard nobody answers for, and one whose worker died is never filled in:
 * both are passed over for the next. Throws where no file can be written.
 */
export async function joinSharedDashboard(
  runner: number,
  hostname: string,
  timeoutMs: number,
  folder: string = ownFolder()
): Promise<{ dashboard: SharedDashboard } | { file: string }> {
  for (let nth = 0; ; nth++) {
    const file = fileOf(folder, runner, nth)
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (claim(file)) {
        return { file }
      }
      const dashboard = readSharedDashboard(file)
      if (dashboard && (await answers(dashboard.port, hostname))) {
        return { dashboard }
      }
      if (dashboard || Date.now() > deadline) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
  }
}
