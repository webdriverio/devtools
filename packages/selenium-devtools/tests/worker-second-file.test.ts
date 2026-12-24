import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { MochaTestCtx } from '../src/types.js'

type Hooks = { onDriverCreated(driver: unknown): Promise<void> }

describe('a worker that is handed a second file', () => {
  let dir: string
  const { send } = process
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'several-files-'))
    process.env.MOCHA_WORKER_ID = '0'
    process.send = () => true
  })
  afterEach(() => {
    delete process.env.MOCHA_WORKER_ID
    process.send = send
    vi.doUnmock('../src/driverPatcher.js')
    vi.resetModules()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // Regression: the end of the first file closed the recording for good, so the second left nothing.
  it('records it too', async () => {
    let hooks: Hooks | undefined
    vi.doMock('../src/driverPatcher.js', async (original) => ({
      ...(await original<object>()),
      patchSelenium: (given: Hooks) => {
        hooks = given
        return true
      }
    }))
    const { DevTools, mochaHooks } = await import('../src/index.js')
    DevTools.configure({ mode: 'trace' })
    const run = mochaHooks()

    for (const name of ['first', 'second']) {
      const folder = path.join(dir, name)
      fs.mkdirSync(folder)
      run.beforeAll()
      await hooks!.onDriverCreated({
        getSession: async () => ({ getId: () => name })
      })
      const currentTest = {
        title: 'opens the page',
        file: path.join(folder, 'spec.js'),
        parent: { title: name },
        state: 'passed'
      } as MochaTestCtx
      run.beforeEach.call({ currentTest })
      await run.afterEach.call({ currentTest })
      await run.afterAll.call({})
    }

    const traces = fs
      .readdirSync(dir, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith('.zip'))
    expect(traces.map((file) => file.split(path.sep)[0]).sort()).toEqual([
      'first',
      'second'
    ])
  })
})
