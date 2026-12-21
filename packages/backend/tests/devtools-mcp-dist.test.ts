/**
 * The shipped commands, as an AI client and an adapter run them: the
 * `devtools-backend` bin started with `--mcp` records itself, `devtools-mcp`
 * reaches it over stdio with no port named, and a SIGTERM removes the record.
 * Runs against `dist/`, so it is skipped until the backend is built.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import url from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const DIST = path.join(
  path.dirname(url.fileURLToPath(import.meta.url)),
  '..',
  'dist'
)
const SERVER = path.join(DIST, 'server.js')
const MCP = path.join(DIST, 'mcp-stdio.js')
const built = fs.existsSync(SERVER) && fs.existsSync(MCP)

let backend: ChildProcess | undefined
let home = ''

afterEach(() => {
  backend?.kill('SIGKILL')
  backend = undefined
  if (home) {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

function startBackend(env: NodeJS.ProcessEnv): Promise<number> {
  backend = spawn(process.execPath, [SERVER, '--mcp', '--port', '3970'], {
    env,
    stdio: ['ignore', 'pipe', 'ignore']
  })
  return new Promise((resolve, reject) => {
    let out = ''
    backend!.stdout!.on('data', (chunk) => {
      out += String(chunk)
      const port = /listening at http:\/\/[^:]+:(\d+)/.exec(out)?.[1]
      if (
        port &&
        out.includes('npx -y -p @wdio/devtools-backend devtools-mcp')
      ) {
        resolve(Number(port))
      }
    })
    backend!.once('exit', () => reject(new Error(`backend exited: ${out}`)))
  })
}

async function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) {
    return
  }
  await new Promise((resolve) => child.once('exit', resolve))
}

describe.skipIf(!built)(
  'devtools-mcp and devtools-backend --mcp, built',
  () => {
    it('reach the running dashboard with no port named, and forget it on SIGTERM', async () => {
      home = fs.mkdtempSync(path.join(os.tmpdir(), 'devtools-mcp-home-'))
      const env = { ...process.env, HOME: home, USERPROFILE: home }
      const port = await startBackend(env)
      const record = path.join(home, '.wdio-devtools', 'live', `${port}.json`)
      expect(fs.existsSync(record)).toBe(true)

      const client = new Client({ name: 'test', version: '1' })
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [MCP],
          env: env as Record<string, string>,
          stderr: 'ignore'
        })
      )
      const result = await client.callTool({
        name: 'live_status',
        arguments: {}
      })
      await client.close()
      expect(JSON.stringify(result)).toContain('workerConnected')

      backend!.kill('SIGTERM')
      await exited(backend!)
      expect(fs.existsSync(record)).toBe(false)
    }, 60_000)
  }
)
