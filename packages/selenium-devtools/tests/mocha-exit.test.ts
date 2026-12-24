import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const HOOKS = new URL('../src/runnerHooks/mocha.ts', import.meta.url).href
const require = createRequire(import.meta.url)
const MOCHA = path.join(
  path.dirname(require.resolve('mocha/package.json')),
  'bin/mocha.js'
)

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mocha-exit-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

// Regression: `mocha --exit` ends the process after the last hook, which cut the trace off half way.
it('has the trace written before `mocha --exit` ends the process', () => {
  const trace = path.join(dir, 'trace.zip')
  const plugin = path.join(dir, 'plugin.mjs')
  const spec = path.join(dir, 'fails.spec.mjs')
  fs.writeFileSync(
    plugin,
    `import fs from 'node:fs'
import { buildMochaRootHooks } from ${JSON.stringify(HOOKS)}
const skip = () => {}
export const mochaHooks = buildMochaRootHooks({
  onTestStart: skip,
  onTestEnd: async () => {},
  onScenarioStart: skip,
  onScenarioEnd: async () => {},
  onTestRunComplete: async () => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    fs.writeFileSync(${JSON.stringify(trace)}, 'trace')
  }
})
`
  )
  fs.writeFileSync(spec, "it('fails', () => { throw new Error('on purpose') })")

  const run = spawnSync(
    process.execPath,
    ['--import', 'tsx', MOCHA, '--exit', '--require', plugin, spec],
    { cwd: ROOT, encoding: 'utf8', timeout: 30_000 }
  )

  expect(run.stdout).toContain('1 failing')
  expect(run.status).toBe(1)
  expect(fs.existsSync(trace)).toBe(true)
}, 30_000)
