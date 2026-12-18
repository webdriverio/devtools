import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { WS_PATHS } from '@wdio/devtools-shared'

import { startDetachedBackend } from '../src/helpers/detachedBackend.js'

const require = createRequire(import.meta.url)
// The detached process serves the built backend and app, so this needs `pnpm build` first.
const backendBuilt = (() => {
  try {
    const backend = require.resolve('@wdio/devtools-backend')
    // The workspace links the app into the backend package, which serves its dist.
    const app = path.join(
      path.dirname(backend),
      '..',
      'node_modules/@wdio/devtools-app/dist'
    )
    return fs.existsSync(backend) && fs.existsSync(app)
  } catch {
    return false
  }
})()

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, 'localhost', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect(port, 'localhost')
    sock.once('connect', () => {
      sock.destroy()
      resolve(true)
    })
    sock.once('error', () => resolve(false))
  })
}

describe('startDetachedBackend', () => {
  // Regression: the detached backend outlived every run, so each one left a process holding a port.
  it.skipIf(!backendBuilt)(
    'exits once the dashboard has come and gone',
    async () => {
      const port = await freePort()
      const { pid } = await startDetachedBackend({
        port,
        hostname: 'localhost',
        idleExitMs: 200
      })
      try {
        const dashboard = new WebSocket(
          `ws://localhost:${port}${WS_PATHS.client}`
        )
        await new Promise((resolve, reject) => {
          dashboard.once('open', resolve)
          dashboard.once('error', reject)
        })
        dashboard.close()

        const deadline = Date.now() + 8000
        while ((await listening(port)) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        expect(await listening(port)).toBe(false)
      } finally {
        // A failure above must not leave the detached process holding the port.
        try {
          if (pid) {
            process.kill(pid)
          }
        } catch {
          // already exited, as it should have
        }
      }
    },
    15000
  )
})
