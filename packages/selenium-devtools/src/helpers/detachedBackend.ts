import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'

import { errorMessage } from '@wdio/devtools-core'

import { TIMING } from '../constants.js'

const require = createRequire(import.meta.url)

interface DetachedBackendOptions {
  port: number
  hostname: string
  /** Serve the dashboard's tools to an AI over MCP. */
  mcp?: boolean
}

// The detached process runs this fixed script with its options as an argument, so no value is ever part of the code. Exiting on a signal runs the backend's 'exit' handlers, which remove its record for `devtools-mcp`.
const BACKEND_START_SCRIPT =
  "const { backendPath, options, idleExitMs } = JSON.parse(process.argv[1]); for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => process.exit(0)); import(backendPath).then(m => m.start({ ...options, idleExit: { afterMs: idleExitMs, onIdle: () => m.stop().finally(() => process.exit(0)) } })).then(({ port }) => { if (process.connected) process.send({ port }, () => process.disconnect()) }).catch(err => { console.error(err); process.exit(1) })"

/** The node arguments that start the backend with these options, stopping it once the dashboard and the run are gone, or exiting 1. */
export function backendStartArgs(
  backendPath: string,
  { port, hostname, mcp }: DetachedBackendOptions,
  idleExitMs: number = TIMING.BACKEND_IDLE_EXIT
): string[] {
  const options = { port, hostname, ...(mcp ? { mcp } : {}) }
  return [
    '-e',
    BACKEND_START_SCRIPT,
    JSON.stringify({ backendPath, options, idleExitMs })
  ]
}

export async function startDetachedBackend(
  opts: DetachedBackendOptions & {
    readyTimeoutMs?: number
    idleExitMs?: number
  }
): Promise<{ port: number; pid: number | undefined }> {
  const backendPath = require.resolve('@wdio/devtools-backend')
  // Detached so it outlives the runner's tree-kill; nothing else stops it, so it exits once the dashboard and the run are gone.
  const child = spawn(
    process.execPath,
    backendStartArgs(backendPath, opts, opts.idleExitMs),
    {
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    }
  )
  child.unref()

  try {
    const port = await boundPort(child, opts.readyTimeoutMs ?? 10000)
    return { port, pid: child.pid }
  } catch (error) {
    // One that never came up must not linger detached either.
    child.kill()
    throw new Error(
      `Detached backend never came up on ${opts.hostname}:${opts.port}: ${errorMessage(error)}`
    )
  }
}

/** The port the backend says it listens on: another run can take the one asked for first, and answer there. */
function boundPort(child: ChildProcess, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`no answer in ${timeoutMs} ms`)),
      timeoutMs
    )
    child.once('message', (message) => {
      clearTimeout(timer)
      resolve((message as { port: number }).port)
    })
    child.once('error', reject)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`it exited with code ${code}`))
    })
  })
}
