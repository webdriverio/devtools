import { describe, expect, it } from 'vitest'

import {
  assertParallel,
  isParallelCount,
  parallelFromEnv,
  RUNNER_ENV
} from '../src/runner.js'

describe('how many suites run at once', () => {
  it('is an integer from 1', () => {
    expect([1, 3].every(isParallelCount)).toBe(true)
    expect([0, -1, 1.5, NaN, '2', null].some(isParallelCount)).toBe(false)
  })

  it('is refused as an option when it is anything else', () => {
    expect(() => assertParallel(undefined)).not.toThrow()
    expect(() => assertParallel(2)).not.toThrow()
    expect(() => assertParallel(0)).toThrow('"parallel" is 0')
  })

  it('is read from the environment, where nonsense counts as unset', () => {
    const read = (value?: string) =>
      parallelFromEnv({ [RUNNER_ENV.PARALLEL]: value })
    expect(read('2')).toBe(2)
    expect([read(), read(''), read('0'), read('many')]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined
    ])
  })
})
