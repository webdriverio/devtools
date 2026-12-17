import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { expect as jestExpect } from 'expect'
import {
  captureExpect,
  captureGlobalExpect,
  claimMatcherCall,
  isJestExpect,
  wrapExpect
} from '../src/expect-capture.js'
import type { CapturedAssert } from '../src/assert-patcher.js'

let rows: CapturedAssert[] = []
const sink = {
  record: (cmd: CapturedAssert) => rows.push(cmd),
  isActive: () => true
}

type Custom = {
  toBeClaimed(): void
  toBeClaimedLater(): Promise<void>
  toFailClaimed(): void
}

// A matcher whose row another recorder owns, as expect-webdriverio's hooks do.
jestExpect.extend({
  toBeClaimed() {
    claimMatcherCall()
    return { pass: true, message: () => '' }
  },
  async toBeClaimedLater() {
    await Promise.resolve()
    claimMatcherCall()
    return { pass: true, message: () => '' }
  },
  toFailClaimed() {
    claimMatcherCall()
    return { pass: false, message: () => 'element not displayed' }
  }
})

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
})

describe('wrapExpect', () => {
  const wrapped = wrapExpect(jestExpect as never, sink, (args) =>
    args[0] === 'Welcome' ? 'h1' : undefined
  ) as unknown as typeof jestExpect

  it("names the element the adapter's lookup finds for the received value", () => {
    wrapped('Welcome').toBe('Welcome')
    wrapped('Other').toBe('Other')
    expect(rows.map((r) => r.selector)).toEqual(['h1', undefined])
  })

  it('records no row for a matcher call another recorder claimed, passing or failing', async () => {
    const custom = () => wrapped('x') as unknown as Custom
    custom().toBeClaimed()
    await custom().toBeClaimedLater()
    thrownBy(() => custom().toFailClaimed())
    wrapped('x').toBe('x')
    expect(rows.map((r) => r.command)).toEqual(['expect.toBe'])
  })

  it('records a later call after a claimed one', () => {
    ;(wrapped('x') as unknown as Custom).toBeClaimed()
    wrapped('x').not.toBe('y')
    expect(rows.map((r) => r.command)).toEqual(['expect.not.toBe'])
  })
})

describe('claimMatcherCall', () => {
  it('does nothing outside a wrapped matcher call', () => {
    expect(() => claimMatcherCall()).not.toThrow()
  })
})

describe('isJestExpect', () => {
  it("tells jest's expect from chai's or Jasmine's", () => {
    expect(isJestExpect(jestExpect)).toBe(true)
    expect(isJestExpect(() => ({}))).toBe(false)
    expect(isJestExpect(undefined)).toBe(false)
  })
})

describe('captureExpect', () => {
  it("wraps jest's expect once and returns anything else as it is", () => {
    const first = captureExpect(jestExpect, sink)
    expect(first).not.toBe(jestExpect)
    expect(captureExpect(first, sink)).toBe(first)
    const hybrid = () => ({})
    expect(captureExpect(hybrid, sink)).toBe(hybrid)
  })
})

describe('captureGlobalExpect', () => {
  const g = globalThis as { expect?: unknown }
  const original = g.expect
  afterEach(() => {
    g.expect = original
  })

  it('records the global expect with the lookup it is given', () => {
    g.expect = jestExpect
    expect(captureGlobalExpect(sink, () => '#name')).toBe(true)
    ;(g.expect as typeof jestExpect)('Ada').toBe('Ada')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ command: 'expect.toBe', selector: '#name' })
  })
})
