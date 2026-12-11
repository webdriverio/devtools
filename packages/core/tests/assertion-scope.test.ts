import { describe, expect, it } from 'vitest'
import type { AssertEmitters } from '../src/assert-patcher.js'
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

  it("keeps a custom thenable's own members, so its chains still work, and records once it settles", async () => {
    const { outcomes, emitters } = recorder()
    const thenable = {
      and: 'chain',
      then: (resolve: (v: string) => void) => resolve('ok')
    }
    const returned = runAssertion(emitters, () => thenable)
    expect(returned.and).toBe('chain')
    expect(await returned).toBe('ok')
    expect(outcomes).toEqual(['passed'])
  })

  it('leaves a failure nobody awaits an unhandled rejection, as it was unwrapped', async () => {
    const { emitters } = recorder()
    const others = process.listeners('unhandledRejection')
    process.removeAllListeners('unhandledRejection')
    const unhandled: unknown[] = []
    process.on('unhandledRejection', (reason) => unhandled.push(reason))
    try {
      const boom = new Error('not awaited')
      void runAssertion(emitters, () => Promise.reject(boom))
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).toEqual([boom])
    } finally {
      process.removeAllListeners('unhandledRejection')
      others.forEach((listener) => process.on('unhandledRejection', listener))
    }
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

  it('builds the emitters when the call starts, so a row takes its start and not its end', async () => {
    const order: string[] = []
    const emitters = (): AssertEmitters => {
      order.push('emitters')
      return { passed: () => order.push('passed'), failed: () => {} }
    }
    await runAssertion(emitters, async () => {
      order.push('ran')
      await Promise.resolve()
    })
    expect(order).toEqual(['emitters', 'ran', 'passed'])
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
