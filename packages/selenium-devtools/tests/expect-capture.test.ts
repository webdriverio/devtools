import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { expect as jestExpect } from 'expect'
import type { CapturedAssert } from '@wdio/devtools-core'
import type * as AssertPatcher from '../src/assertPatcher.js'

vi.mock('../src/assertPatcher.js', async (importOriginal) => ({
  ...(await importOriginal<typeof AssertPatcher>()),
  resolveAssertTarget: (args: unknown[]) =>
    args[0] === 'Welcome' ? 'h1' : undefined
}))

const { captureGlobalExpect, wrapExpect } =
  await import('../src/expect-capture.js')

let rows: CapturedAssert[] = []
let active = true
const sink = {
  record: (cmd: CapturedAssert) => rows.push(cmd),
  isActive: () => active
}
const wrapped = wrapExpect(
  jestExpect as never,
  sink
) as unknown as typeof jestExpect

const thrownBy = (fn: () => unknown): Error => {
  try {
    fn()
  } catch (err) {
    return err as Error
  }
  throw new Error('did not throw')
}

beforeEach(() => {
  rows = []
  active = true
  jestExpect.setState({ suppressedErrors: [] })
})

describe('jest expect capture', () => {
  it('records a passing matcher with its arguments, call site and the element its value was read from', () => {
    wrapped('Welcome').toBe('Welcome')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      command: 'expect.toBe',
      args: ['Welcome'],
      result: 'passed',
      error: undefined,
      selector: 'h1'
    })
    expect(rows[0].callSource).toContain('expect-capture.test.ts:')
  })

  it("records a failing matcher with its message and values, and leaves jest's own error untouched", () => {
    const unwrapped = thrownBy(() => jestExpect('Welcome').toBe('Goodbye'))
    const error = thrownBy(() => wrapped('Welcome').toBe('Goodbye'))
    expect(error.message).toBe(unwrapped.message)
    expect(rows).toHaveLength(1)
    const [row] = rows
    expect(row.command).toBe('expect.toBe')
    expect(row.result).toEqual({
      passed: false,
      actual: 'Welcome',
      expected: 'Goodbye'
    })
    expect(row.error).not.toBe(error)
    expect(row.error?.message).not.toContain('\u001b[')
    expect(row.error?.message).toContain('Expected: "Goodbye"')
  })

  it("gives a failing matcher's error the stack jest would have, starting at the spec's call", () => {
    const error = thrownBy(() => wrapped('Welcome').toBe('Goodbye'))
    const frames = error.stack!.split('\n').filter((l) => l.includes(' at '))
    expect(frames[0]).toContain('expect-capture.test.ts')
    expect(error.stack).not.toContain('src/expect-capture.ts')
    expect(error.stack).not.toContain('src/assertion-scope.ts')
  })

  it("keeps a custom matcher's own frames on an error it throws", () => {
    jestExpect.extend({
      toBreak() {
        throw new TypeError('matcher bug')
      }
    })
    const error = thrownBy(() =>
      (wrapped('x') as unknown as { toBreak(): void }).toBreak()
    )
    const frames = error.stack!.split('\n').filter((l) => l.includes(' at '))
    expect(frames[0]).toContain('toBreak')
    expect(error.stack).toContain('expect-capture.test.ts')
    expect(error.stack).not.toContain('src/expect-capture.ts')
  })

  it("keeps the wrapper's frames out of a resolves matcher on a promise that rejects", async () => {
    const error = (await wrapped(Promise.reject(new Error('x')))
      .resolves.toBe(1)
      .catch((err: unknown) => err)) as Error
    expect(error.stack).toContain('expect-capture.test.ts')
    expect(error.stack).not.toContain('src/expect-capture.ts')
  })

  it("keeps the wrapper's frames out of a failing resolves matcher's stack", async () => {
    const error = (await wrapped(Promise.resolve(1))
      .resolves.toBe(2)
      .catch((err: unknown) => err)) as Error
    expect(error.stack).toContain('expect-capture.test.ts')
    expect(error.stack).not.toContain('src/expect-capture.ts')
    expect(error.stack).not.toContain('src/assertion-scope.ts')
  })

  it('keeps .not in the command, for a pass and a failure', () => {
    wrapped('Welcome').not.toBe('Goodbye')
    thrownBy(() => wrapped('Welcome').not.toBe('Welcome'))
    expect(rows.map((r) => [r.command, r.result === 'passed'])).toEqual([
      ['expect.not.toBe', true],
      ['expect.not.toBe', false]
    ])
  })

  it('records a resolves/rejects matcher once its promise settles', async () => {
    await wrapped(Promise.resolve(3)).resolves.toBe(3)
    await expect(
      wrapped(Promise.reject(new Error('boom'))).rejects.not.toThrow('boom')
    ).rejects.toThrow()
    expect(rows.map((r) => [r.command, r.result === 'passed'])).toEqual([
      ['expect.resolves.toBe', true],
      ['expect.rejects.not.toThrow', false]
    ])
  })

  it('records a custom matcher once, not the expect calls it makes itself', () => {
    jestExpect.extend({
      toBeGreeting(received: string) {
        wrapped(received).toMatch(/^Welcome/)
        return { pass: true, message: () => '' }
      }
    })
    ;(wrapped('Welcome') as unknown as { toBeGreeting(): void }).toBeGreeting()
    expect(rows.map((r) => r.command)).toEqual(['expect.toBeGreeting'])
  })

  it('records a failure the matcher reported to jest without throwing', () => {
    jestExpect.extend({
      toFailSoftly() {
        ;(this as unknown as { dontThrow: () => void }).dontThrow()
        return { pass: false, message: () => 'differs from the snapshot' }
      }
    })
    ;(wrapped('x') as unknown as { toFailSoftly(): void }).toFailSoftly()
    expect(rows).toHaveLength(1)
    expect(rows[0].error?.message).toContain('differs from the snapshot')
  })

  it("does not give a pending matcher's row a failure another matcher reported without throwing", async () => {
    jestExpect.extend({
      toFailSoftly() {
        ;(this as unknown as { dontThrow: () => void }).dontThrow()
        return { pass: false, message: () => 'differs from the snapshot' }
      }
    })
    const pending = wrapped(Promise.resolve(1)).resolves.toBe(1)
    ;(wrapped('x') as unknown as { toFailSoftly(): void }).toFailSoftly()
    await pending
    const failSoftly = wrapped(Promise.resolve('x')).resolves as unknown as {
      toFailSoftly(): Promise<void>
    }
    await failSoftly.toFailSoftly()
    expect(
      rows.map((r) => [r.command, r.result === 'passed', r.error?.message])
    ).toEqual([
      ['expect.toFailSoftly', false, expect.stringContaining('snapshot')],
      ['expect.resolves.toBe', true, undefined],
      [
        'expect.resolves.toFailSoftly',
        false,
        expect.stringContaining('snapshot')
      ]
    ])
  })

  it("keeps expect's own members working", () => {
    wrapped('Welcome').toEqual(wrapped.any(String))
    expect(wrapped.getState()).toBe(jestExpect.getState())
    expect(rows.map((r) => r.command)).toEqual(['expect.toEqual'])
  })

  it('records nothing while inactive', () => {
    active = false
    wrapped('Welcome').toBe('Welcome')
    thrownBy(() => wrapped('Welcome').toBe('Goodbye'))
    expect(rows).toEqual([])
  })
})

describe('captureGlobalExpect', () => {
  const g = globalThis as { expect?: unknown }
  const original = g.expect
  afterEach(() => {
    g.expect = original
  })

  it("wraps a jest-style global expect once, and leaves chai's alone", () => {
    g.expect = jestExpect
    expect(captureGlobalExpect(sink)).toBe(true)
    const first = g.expect
    expect(first).not.toBe(jestExpect)
    expect(captureGlobalExpect(sink)).toBe(true)
    expect(g.expect).toBe(first)

    const chaiStyle = () => ({})
    g.expect = chaiStyle
    expect(captureGlobalExpect(sink)).toBe(false)
    expect(g.expect).toBe(chaiStyle)
  })
})
