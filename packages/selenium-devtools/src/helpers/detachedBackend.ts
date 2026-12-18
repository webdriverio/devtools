import net from 'node:net'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

import { TIMING } from '../constants.js'

const require = createRequire(import.meta.url)

export async function startDetachedBackend(opts: {
  port: number
  hostname: string
  readyTimeoutMs?: number
  idleExitMs?: number
}): Promise<{ port: number; pid: number | undefined }> {
  const backendPath = require.resolve('@wdio/devtools-backend')
  // Detached so it outlives the runner's tree-kill; nothing else stops it, so it exits once the dashboard and the run are gone.
  const idleExit = `{ afterMs: ${opts.idleExitMs ?? TIMING.BACKEND_IDLE_EXIT}, onIdle: () => m.stop().finally(() => process.exit(0)) }`
  const code = `import(${JSON.stringify(backendPath)}).then(m => m.start({ port: ${opts.port}, hostname: ${JSON.stringify(opts.hostname)}, idleExit: ${idleExit} })).catch(err => { console.error(err); process.exit(1) })`
  const child = spawn(process.execPath, ['-e', code], {
    detached: true,
    stdio: 'ignore'
  })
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
