import { describe, expect, it, vi } from 'vitest'
import type { AssertEmitters } from '@wdio/devtools-core'
import {
  markAssertionChecked,
  runAssertion,
  stackWithout
} from '../src/assertion-scope.js'

function recorder() {
  const outcomes: string[] = []
  const emitters = (): AssertEmitters => ({
    passed: () => outcomes.push('passed'),
    failed: (err) => outcomes.push(`failed: ${(err as Error).message}`)
  })
  return { outcomes, emitters }
}

describe('runAssertion', () => {
  it('passes the result through and records a pass', () => {
    const { outcomes, emitters } = recorder()
    expect(runAssertion(emitters, () => 42)).toBe(42)
    expect(outcomes).toEqual(['passed'])
  })

  it('rethrows the same error and records the failure', () => {
    const { outcomes, emitters } = recorder()
    const boom = new Error('boom')
    expect(() =>
      runAssertion(emitters, () => {
        throw boom
      })
    ).toThrow(boom)
    expect(outcomes).toEqual(['failed: boom'])
  })

  it('records a promise once it settles, keeping its value or rejection', async () => {
    const { outcomes, emitters } = recorder()
    await expect(runAssertion(emitters, async () => 'ok')).resolves.toBe('ok')
    await expect(
      runAssertion(emitters, async () => {
        throw new Error('late')
      })
    ).rejects.toThrow('late')
    expect(outcomes).toEqual(['passed', 'failed: late'])
  })

  it('returns a thenable as it is rather than a promise of its own', async () => {
    const { outcomes, emitters } = recorder()
    const thenable = Object.assign(Promise.resolve('ok'), { and: 'chain' })
    expect(runAssertion(emitters, () => thenable)).toBe(thenable)
    await thenable
    expect(outcomes).toEqual(['passed'])
  })

  it('records only the outermost call, including one made after an await', async () => {
    const { outcomes, emitters } = recorder()
    await runAssertion(emitters, async () => {
      runAssertion(emitters, () => 1)
      await Promise.resolve()
      runAssertion(emitters, () => 2)
    })
    expect(outcomes).toEqual(['passed'])
  })

  it('records a call that must check something only once it did', () => {
    const { outcomes, emitters } = recorder()
    runAssertion(emitters, () => undefined, { onlyIfChecked: true })
    runAssertion(emitters, () => markAssertionChecked(), {
      onlyIfChecked: true
    })
    expect(outcomes).toEqual(['passed'])
  })

  it('records a failure the library reported without throwing', () => {
    const { outcomes, emitters } = recorder()
    runAssertion(emitters, () => undefined, {
      softFailure: () => new Error('snapshot differs')
    })
    expect(outcomes).toEqual(['failed: snapshot differs'])
  })

  it('builds no emitters for a call that records nothing', () => {
    const emitters = vi.fn()
    runAssertion(emitters, () => undefined, { onlyIfChecked: true })
    expect(emitters).not.toHaveBeenCalled()
  })
})

describe('stackWithout', () => {
  it("keeps the wrapper's frame and drops the library's and native frames after it", () => {
    const stack = [
      'Error',
      '    at wrapper (/pkg/dist/index.js:1:1)',
      '    at overwritingMethodWrapper (/app/node_modules/chai/index.js:9:9)',
      '    at Reflect.get (<anonymous>)',
      '    at Context.<anonymous> (/app/test/login.spec.js:7:3)'
    ].join('\n')
    expect(stackWithout(stack, ['/app/node_modules/chai/'])).toBe(
      [
        'Error',
        '    at wrapper (/pkg/dist/index.js:1:1)',
        '    at Context.<anonymous> (/app/test/login.spec.js:7:3)'
      ].join('\n')
    )
  })

  it('passes a missing stack through', () => {
    expect(stackWithout(undefined, ['/x/'])).toBeUndefined()
  })
})
