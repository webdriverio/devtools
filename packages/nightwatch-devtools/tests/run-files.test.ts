import { fileURLToPath } from 'node:url'

import { describe, expect, it, vi } from 'vitest'

import { onRunFiles } from '../src/helpers/run-files.js'

describe('onRunFiles', () => {
  it('passes on the files Nightwatch lists, unless one test runs alone', async () => {
    const runner = {
      async readTestSource() {
        return ['/a.js', '/b.js']
      }
    }
    const found = vi.fn()
    onRunFiles(found, runner)
    const read: (settings: object, argv?: object) => Promise<string[]> =
      runner.readTestSource
    expect(await read({}, {})).toEqual(['/a.js', '/b.js'])
    expect(found).toHaveBeenCalledExactlyOnceWith(['/a.js', '/b.js'])
    await read({}, { testcase: 'logs in' })
    expect(found).toHaveBeenCalledTimes(1)
  })

  it("finds a Cucumber run's features, unless tags pick some", async () => {
    const example = fileURLToPath(
      new URL('../../../examples/nightwatch/cucumber/features', import.meta.url)
    )
    const runner = {
      async readTestSource() {
        return ['/steps.js']
      }
    }
    const found = vi.fn()
    onRunFiles(found, runner)
    const read: (settings: object, argv?: object) => Promise<string[]> =
      runner.readTestSource
    const settings = {
      test_runner: { type: 'cucumber', options: { feature_path: example } }
    }
    expect(await read(settings, {})).toEqual(['/steps.js'])
    expect(found).toHaveBeenCalledTimes(1)
    const files: string[] = found.mock.calls[0]![0]
    expect(files.length).toBeGreaterThan(0)
    expect(files.every((file) => /^examples.*\.feature$/.test(file))).toBe(true)
    await read(settings, { tags: '@smoke' })
    expect(found).toHaveBeenCalledTimes(1)
  })

  it('does nothing without the runner', () => {
    expect(() => onRunFiles(vi.fn(), undefined)).not.toThrow()
  })
})
