import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CapturedAssert } from '@wdio/devtools-core'
import type * as AssertPatcher from '../src/assertPatcher.js'

vi.mock('../src/assertPatcher.js', async (importOriginal) => ({
  ...(await importOriginal<typeof AssertPatcher>()),
  resolveAssertTarget: (args: unknown[]) =>
    args[0] === 'Welcome' ? 'h1' : undefined
}))

const { captureChaiFrom, patchChai } = await import('../src/chai-capture.js')

let rows: CapturedAssert[] = []
let active = true
const sink = {
  record: (cmd: CapturedAssert) => rows.push(cmd),
  isActive: () => active
}

/** chai's chains are built at runtime; chai 6 ships no types. */
type Chain = { [key: string]: Chain } & ((...args: unknown[]) => Chain)
type PluginAssertion = { assert: (...args: unknown[]) => void }
interface ChaiUtil {
  flag: (assertion: PluginAssertion, key: string) => unknown
  addProperty: (
    ctx: object,
    name: string,
    getter: (this: PluginAssertion) => unknown
  ) => void
}
interface ChaiForTest {
  Assertion: { prototype: object }
  expect: (value: unknown) => Chain
  assert: Record<string, (...args: unknown[]) => void>
  should: () => void
  AssertionError: new (...args: unknown[]) => Error
}

const chaiFile = createRequire(import.meta.url).resolve('chai')
const chai = (await import(pathToFileURL(chaiFile).href)) as ChaiForTest
// Like chai-as-promised: an assertion that returns itself, made thenable.
const util = (chai as unknown as { util: ChaiUtil }).util
util.addProperty(chai.Assertion.prototype, 'settled', function () {
  const done = Promise.resolve(util.flag(this, 'object'))
  this.assert(true, 'settled', 'not settled')
  return Object.assign(this, { then: done.then.bind(done) })
})
patchChai(chai as never, sink, path.dirname(chaiFile))
chai.should()

// vitest's own expect is built on this same chai, so its calls are recorded too: read the rows before asserting.
const take = () => rows.splice(0)
const outcomes = () =>
  take().map((r) => [r.command, r.args, r.result === 'passed'])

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
})

describe('chai capture', () => {
  it('records an expect chain as one row, with its call site and the element its value was read from', () => {
    chai.expect('Welcome').to.equal('Welcome')
    const [row, ...rest] = take()
    expect(rest).toEqual([])
    expect(row).toMatchObject({
      command: 'expect.equal',
      args: ['Welcome'],
      result: 'passed',
      selector: 'h1'
    })
    expect(row.callSource).toContain('chai-capture.test.ts:')
  })

  it("records a failure with chai's message and values, and throws chai's own error", () => {
    const error = thrownBy(() => chai.expect('Welcome').to.equal('Goodbye'))
    const recorded = take()
    expect(error).toBeInstanceOf(chai.AssertionError)
    expect(recorded).toHaveLength(1)
    expect(recorded[0].result).toEqual({
      passed: false,
      actual: 'Welcome',
      expected: 'Goodbye'
    })
    expect(recorded[0].error?.message).toBe(error.message)
    expect(recorded[0].error).not.toBe(error)
  })

  it("keeps the wrapper's frames out of chai's errors, for expect and assert alike", () => {
    for (const error of [
      thrownBy(() => chai.expect('Welcome').to.equal('Goodbye')),
      thrownBy(() => chai.assert.equal('Welcome', 'Goodbye'))
    ]) {
      const frames = error.stack!.split('\n').filter((l) => l.includes(' at '))
      expect(frames[0]).toContain('chai-capture.test.ts')
      expect(error.stack).not.toContain('src/chai-capture.ts')
      expect(error.stack).not.toContain('src/assertion-scope.ts')
    }
    take()
  })

  it('keeps .not in the command', () => {
    chai.expect('Welcome').to.not.equal('Goodbye')
    expect(outcomes()).toEqual([['expect.not.equal', ['Goodbye'], true]])
  })

  it('records a property assertion, a chainable method and a multi-check method as one row each', () => {
    chai.expect(true).to.be.true
    chai.expect([1, 2]).to.include(2)
    chai.expect({ a: 1 }).to.have.property('a', 1)
    expect(outcomes()).toEqual([
      ['expect.true', [], true],
      ['expect.include', [2], true],
      ['expect.property', ['a', 1], true]
    ])
  })

  it('records nothing for a chain that checks nothing', () => {
    void chai.expect('Welcome').to.be.that
    void chai.expect([1]).to.have.length
    expect(take()).toEqual([])
  })

  it('records should and assert calls', () => {
    ;('Welcome' as unknown as { should: Chain }).should.equal('Welcome')
    chai.assert.equal(1, 1)
    chai.assert.isTrue(true)
    expect(outcomes()).toEqual([
      ['expect.equal', ['Welcome'], true],
      ['assert.equal', [1, 1], true],
      ['assert.isTrue', [true], true]
    ])
  })

  it('records a call to the assert function itself, and keeps its error as chai throws it', () => {
    const callable = chai.assert as unknown as (
      value: unknown,
      message?: string
    ) => void
    callable(true)
    const error = thrownBy(() => callable(false, 'not ready'))
    const recorded = outcomes()
    expect(error).toBeInstanceOf(chai.AssertionError)
    expect(error.message).toBe('not ready')
    const frames = error.stack!.split('\n').filter((l) => l.includes(' at '))
    expect(frames[0]).toContain('chai-capture.test.ts')
    expect(error.stack).not.toContain('src/chai-capture.ts')
    expect(recorded).toEqual([
      ['assert', [true], true],
      ['assert', [false, 'not ready'], false]
    ])
  })

  it('records nothing while inactive', () => {
    active = false
    chai.expect('Welcome').to.equal('Welcome')
    chai.assert.equal(1, 1)
    ;(chai.assert as unknown as (value: unknown) => void)(true)
    thrownBy(() => chai.expect('Welcome').to.equal('Goodbye'))
    expect(take()).toEqual([])
  })
})

describe('captureChaiFrom', () => {
  it('finds the chai a spec in the directory would import, from an absolute or relative path, and wraps it once', () => {
    const dir = path.dirname(chaiFile)
    const found = [
      captureChaiFrom(dir, sink),
      captureChaiFrom(path.relative(process.cwd(), dir), sink)
    ]
    take()
    chai.expect(1).to.equal(1)
    expect(take()).toHaveLength(1)
    expect(found).toEqual([true, true])
  })
})

describe('a chai plugin whose assertions are thenable, registered before the patch', () => {
  it('gets its own object back, so its chains still work, and the row records once it settles', async () => {
    const chain = chai.expect(1).to.be.settled
    const chainable = typeof chain.and
    await chain
    const recorded = outcomes()
    expect(chainable).toBe('object')
    expect(recorded).toEqual([['expect.settled', [], true]])
  })
})
