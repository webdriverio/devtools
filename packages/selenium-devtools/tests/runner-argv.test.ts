import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const FIXTURE = fileURLToPath(
  new URL('./fixtures/runner-argv.ts', import.meta.url)
)

/** Starts a runner whose forked worker prints the command line it finds. */
function argvInWorker(env: NodeJS.ProcessEnv): string[] {
  const { stdout, stderr } = spawnSync(
    process.execPath,
    ['--import', 'tsx', FIXTURE, '--jobs', '2', 'a spec.js'],
    { encoding: 'utf8', env: { ...process.env, ...env } }
  )
  expect(stderr).toBe('')
  return JSON.parse(stdout) as string[]
}

// Regression: a rerun from a parallel run started the runner's worker script, which ran no test.
describe('the command line a worker reruns', () => {
  it('is the one its runner left, argument for argument', () => {
    // Node's own flags too: a spec in TypeScript does not load without them.
    expect(argvInWorker({ SHARE: '1' }).slice(1)).toEqual([
      '--import',
      'tsx',
      FIXTURE,
      '--jobs',
      '2',
      'a spec.js'
    ])
  })

  it.skipIf(process.platform === 'win32')(
    'is asked of the system when the runner left none',
    () => {
      const argv = argvInWorker({ SHARE: '' })
      expect(argv.join(' ')).toContain(`${FIXTURE} --jobs 2 a spec.js`)
    }
  )
})
