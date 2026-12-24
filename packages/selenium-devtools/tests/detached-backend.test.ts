import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { WS_PATHS } from '@wdio/devtools-shared'

import {
  backendStartArgs,
  startDetachedBackend
} from '../src/helpers/detachedBackend.js'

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

  // Regression: two runs started together ended up in the first one's dashboard, and the second backend was left running.
  it.skipIf(!backendBuilt)(
    'reports the port it listens on when another run took the one asked for',
    async () => {
      const other = net.createServer()
      await new Promise<void>((resolve) =>
        other.listen(0, 'localhost', () => resolve())
      )
      const taken = (other.address() as net.AddressInfo).port
      const { port, pid } = await startDetachedBackend({
        port: taken,
        hostname: 'localhost'
      })
      try {
        expect(port).not.toBe(taken)
        expect(await listening(port)).toBe(true)
      } finally {
        process.kill(pid!)
        await new Promise((resolve) => other.close(resolve))
      }
    },
    15000
  )
})

describe('backendStartArgs', () => {
  const optionsOf = (args: string[]) =>
    (JSON.parse(args[2]!) as { options: Record<string, unknown> }).options

  it('starts the backend with the dashboard tools on when mcp is set', () => {
    expect(
      optionsOf(
        backendStartArgs('/b/index.js', {
          port: 3002,
          hostname: 'localhost',
          mcp: true
        })
      )
    ).toEqual({ port: 3002, hostname: 'localhost', mcp: true })
  })

  it('leaves them off otherwise, and keeps every value out of the script', () => {
    const args = backendStartArgs('/b/index.js', {
      port: 3002,
      hostname: "local'host"
    })
    expect(optionsOf(args)).toEqual({ port: 3002, hostname: "local'host" })
    expect(args[1]).not.toContain('local')
    expect(args[1]).not.toContain('/b/index.js')
    expect(JSON.parse(args[2]!)).toMatchObject({ backendPath: '/b/index.js' })
  })

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    it(`exits cleanly on ${signal}, so the backend's exit handlers remove its record`, async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'detached-script-'))
      const marker = path.join(dir, 'exited')
      const stub = path.join(dir, 'backend.mjs')
      fs.writeFileSync(
        stub,
        `import fs from 'node:fs'
export function start() {
  process.on('exit', () => fs.writeFileSync(${JSON.stringify(marker)}, 'gone'))
  console.log('ready')
  return new Promise(() => setInterval(() => {}, 1000))
}`
      )
      const child = spawn(
        process.execPath,
        backendStartArgs(stub, { port: 3002, hostname: 'localhost' })
      )
      await new Promise((resolve) => child.stdout.once('data', resolve))
      child.kill(signal)
      const code = await new Promise((resolve) => child.once('exit', resolve))
      expect(code).toBe(0)
      expect(fs.existsSync(marker)).toBe(true)
      fs.rmSync(dir, { recursive: true, force: true })
    })
  }
})
