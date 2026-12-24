import net from 'node:net'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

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
  "const { backendPath, options, idleExitMs } = JSON.parse(process.argv[1]); for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => process.exit(0)); import(backendPath).then(m => m.start({ ...options, idleExit: { afterMs: idleExitMs, onIdle: () => m.stop().finally(() => process.exit(0)) } })).catch(err => { console.error(err); process.exit(1) })"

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
      stdio: 'ignore'
    }
  )
  child.unref()

  const deadline = Date.now() + (opts.readyTimeoutMs ?? 10000)
  while (Date.now() < deadline) {
    if (await canConnect(opts.port, opts.hostname)) {
      return { port: opts.port, pid: child.pid }
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  // One that never came up must not linger detached either.
  child.kill()
  throw new Error(
    `Detached backend never came up on ${opts.hostname}:${opts.port}`
  )
}

function canConnect(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect(port, host)
    sock.once('connect', () => {
      sock.destroy()
      resolve(true)
    })
    sock.once('error', () => {
      sock.destroy()
      resolve(false)
    })
  })
}
