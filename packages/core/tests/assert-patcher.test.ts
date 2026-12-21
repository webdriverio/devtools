import { describe, it, expect, beforeEach, vi } from 'vitest'
import assert from 'node:assert'
import {
  ASSERT_PATCHED_SYMBOL,
  TRACKED_ASSERT_METHODS,
  assertionEmitters,
  capturedAssertToCommandLog,
  matcherAssertionToCommandLog,
  patchNodeAssert,
  safeSerializeAssertArg,
  type CapturedAssert
} from '../src/assert-patcher.js'
import { getCallSourceFromStack, isAssertFromUserCode } from '../src/stack.js'

// Stub the stack resolvers so tests choose whether an assert looks like it
// originated in user code (a frame + a direct user caller) or a
// dependency/internal (no frame, or an indirect framework caller).
vi.mock('../src/stack.js', () => ({
  getCallSourceFromStack: vi.fn(),
  isAssertFromUserCode: vi.fn()
}))

const USER_FRAME = {
  filePath: '/specs/login.ts',
  callSource: '/specs/login.ts:12:3'
}
const INTERNAL_FRAME = { filePath: undefined, callSource: undefined }

// Snapshot real methods once so each test starts from a fresh assert. Both the
// default namespace and `assert.strict` are patched, so restore both.
const ASSERT_MUT = assert as unknown as Record<string | symbol, unknown>
const STRICT_MUT = (
  assert as unknown as { strict: Record<string | symbol, unknown> }
).strict
const originals: Record<string, unknown> = {}
const strictOriginals: Record<string, unknown> = {}
for (const m of TRACKED_ASSERT_METHODS) {
  originals[m] = ASSERT_MUT[m]
  strictOriginals[m] = STRICT_MUT[m]
}

beforeEach(() => {
  delete ASSERT_MUT[ASSERT_PATCHED_SYMBOL]
  for (const m of TRACKED_ASSERT_METHODS) {
    ASSERT_MUT[m] = originals[m]
    STRICT_MUT[m] = strictOriginals[m]
  }
  // Default: every assert looks like it came from user code so captures fire.
  vi.mocked(getCallSourceFromStack).mockReturnValue(USER_FRAME)
  vi.mocked(isAssertFromUserCode).mockReturnValue(true)
})

describe('safeSerializeAssertArg', () => {
  // One sweep covers every branch — function, RegExp, plain object,
  // cyclic-object fallback, passthrough primitives.
  it('coerces each input class to a JSON-safe value', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(safeSerializeAssertArg(/foo/gi)).toBe('/foo/gi')
    expect(safeSerializeAssertArg(() => 0)).toBe('[Function]')
    expect(safeSerializeAssertArg({ a: 1 })).toEqual({ a: 1 })
    expect(safeSerializeAssertArg(cyclic)).toBe('[object Object]')
    expect(safeSerializeAssertArg(42)).toBe(42)
    expect(safeSerializeAssertArg(null)).toBe(null)
  })
})

describe('patchNodeAssert', () => {
  it('emits a passed capture on sync success', () => {
    const captured: CapturedAssert[] = []
    expect(patchNodeAssert((c) => captured.push(c))).toBe(true)
    assert.equal(1, 1)
    expect(captured[0]).toMatchObject({
      command: 'assert.equal',
      args: [1, 1],
      result: 'passed',
      error: undefined
    })
  })

  it('emits a failed capture (with the thrown error) and re-throws on sync failure', () => {
    const captured: CapturedAssert[] = []
    patchNodeAssert((c) => captured.push(c))
    expect(() => assert.equal(1, 2)).toThrow()
    // A failed node:assert carries its clean actual/expected (not node's
    // ANSI-stripped char-diff) so the trace renders labelled rows.
    expect(captured[0].result).toMatchObject({
      passed: false,
      actual: 1,
      expected: 2
    })
    expect(captured[0].error).toBeInstanceOf(Error)
  })

  it('carries clean expected/actual and a header-only message for a strict string diff', () => {
    const captured: CapturedAssert[] = []
    patchNodeAssert((c) => captured.push(c))
    // strict.equal is what produces node's colored char-diff (the source of the
    // 'ExampleThis DIs Nomt…' mush once ANSI is stripped downstream).
    expect(() =>
      assert.strict.equal('Example Domain', 'This Is Not The Heading')
    ).toThrow()
    // node's clean props, not its char-diff, drive the rows.
    expect(captured[0].result).toMatchObject({
      passed: false,
      actual: 'Example Domain',
      expected: 'This Is Not The Heading'
    })
    // The auto-generated diff body is rebuilt as a value-bearing Expected/
    // Received block — never the ANSI-stripped char-diff mush.
    const message = captured[0].error?.message ?? ''
    expect(message).toContain('Expected values to be strictly equal:')
    expect(message).toContain("Expected: 'This Is Not The Heading'")
    expect(message).toContain("Received: 'Example Domain'")
    expect(message).not.toContain('ExampleThis')
  })

  it('leaves the call a plain node:assert while its gate is off, then captures once it is on', () => {
    const captured: CapturedAssert[] = []
    let active = false
    patchNodeAssert(
      (c) => captured.push(c),
      undefined,
      undefined,
      () => active
    )
    const failure = (): string => {
      try {
        assert.strict.equal('Example Domain', 'This Is Not The Heading')
      } catch (err) {
        return (err as Error).message
      }
      return ''
    }
    expect(failure()).not.toContain("Expected: 'This Is Not The Heading'")
    expect(captured).toHaveLength(0)
    active = true
    expect(failure()).toContain("Expected: 'This Is Not The Heading'")
    expect(captured).toHaveLength(1)
  })

  it('handles Promise-returning asserts (rejects/doesNotReject)', async () => {
    const captured: CapturedAssert[] = []
    patchNodeAssert((c) => captured.push(c))
    await assert.doesNotReject(async () => 1)
    await expect(assert.rejects(async () => 1)).rejects.toThrow()
    const results = captured.map((c) => c.result)
    expect(results[0]).toBe('passed') // first resolved
    expect(results[1]).not.toBe('passed') // second rejected → failed capture
  })

  // `import { strict as assert }` (and `assert.strict.*`) reference a separate
  // object; without patching it, strict-mode assertions were never captured.
  it('captures assertions on the strict namespace too', () => {
    const captured: CapturedAssert[] = []
    patchNodeAssert((c) => captured.push(c))
    assert.strict.equal(1, 1)
    expect(() => assert.strict.equal(1, 2)).toThrow()
    expect(captured.map((c) => c.command)).toEqual([
      'assert.equal',
      'assert.equal'
    ])
    expect(captured[0].result).toBe('passed')
    expect(captured[1].result).toMatchObject({ passed: false })
  })

  // Only assertions that originate in user test code should reach the trace.
  // Dependency/framework-internal asserts have no user-code frame on the
  // stack (getCallSourceFromStack yields no call source) and must be dropped.
  describe('user-origin filtering', () => {
    it('drops a passing assert that has no user-code frame', () => {
      vi.mocked(getCallSourceFromStack).mockReturnValue(INTERNAL_FRAME)
      const captured: CapturedAssert[] = []
      patchNodeAssert((c) => captured.push(c))
      assert.equal(1, 1)
      expect(captured).toHaveLength(0)
    })

    it('drops a failing internal assert but still re-throws', () => {
      vi.mocked(getCallSourceFromStack).mockReturnValue(INTERNAL_FRAME)
      const captured: CapturedAssert[] = []
      patchNodeAssert((c) => captured.push(c))
      expect(() => assert.equal(1, 2)).toThrow()
      expect(captured).toHaveLength(0)
    })

    it('drops an internal async assert (rejects/doesNotReject)', async () => {
      vi.mocked(getCallSourceFromStack).mockReturnValue(INTERNAL_FRAME)
      const captured: CapturedAssert[] = []
      patchNodeAssert((c) => captured.push(c))
      await assert.doesNotReject(async () => 1)
      await expect(assert.rejects(async () => 1)).rejects.toThrow()
      expect(captured).toHaveLength(0)
    })

    it('drops a framework assert whose immediate caller is a dependency', () => {
      // A user frame exists deep in the stack, but the assert was fired by a
      // dependency during a user operation — isAssertFromUserCode says no.
      vi.mocked(getCallSourceFromStack).mockReturnValue(USER_FRAME)
      vi.mocked(isAssertFromUserCode).mockReturnValue(false)
      const captured: CapturedAssert[] = []
      patchNodeAssert((c) => captured.push(c))
      assert.equal(1, 1)
      expect(() => assert.equal(1, 2)).toThrow()
      expect(captured).toHaveLength(0)
    })

    it('keeps a user-origin assert and carries its callSource through', () => {
      vi.mocked(getCallSourceFromStack).mockReturnValue(USER_FRAME)
      const captured: CapturedAssert[] = []
      patchNodeAssert((c) => captured.push(c))
      assert.equal(1, 1)
      expect(() => assert.equal(1, 2)).toThrow()
      expect(captured).toHaveLength(2)
      expect(captured[0]).toMatchObject({
        result: 'passed',
        callSource: USER_FRAME.callSource
      })
      expect(captured[1].result).toMatchObject({ passed: false })
      expect(captured[1].error).toBeInstanceOf(Error)
    })
  })

  it('is idempotent — second patch is a no-op and sets the guard symbol', () => {
    const a: CapturedAssert[] = []
    patchNodeAssert((c) => a.push(c))
    const wrapped = ASSERT_MUT['equal']
    const b: CapturedAssert[] = []
    patchNodeAssert((c) => b.push(c))
    expect(ASSERT_MUT['equal']).toBe(wrapped) // same wrapper, NOT re-bound
    expect(ASSERT_MUT[ASSERT_PATCHED_SYMBOL]).toBe(true)
    assert.equal(1, 1)
    expect(a).toHaveLength(1)
    expect(b).toHaveLength(0) // second callback never bound
  })

  it('serializes RegExp args before invoking onCommand', () => {
    const captured: CapturedAssert[] = []
    patchNodeAssert((c) => captured.push(c))
    assert.match('hello', /hello/)
    expect(captured[0].args).toEqual(['hello', '/hello/'])
  })

  // Regression: node:assert dispatches match/doesNotMatch on a function
  // identity check against the module binding (`fn === assert.match` on
  // Node ≤20). A wrapper left installed during the call inverted `match`
  // into `doesNotMatch` — passing regexes threw and failing ones passed.
  describe('match/doesNotMatch inversion regression', () => {
    it('records a failed capture when match does not match', () => {
      const captured: CapturedAssert[] = []
      patchNodeAssert((c) => captured.push(c))
      expect(() => assert.match('a', /b/)).toThrow()
      expect(captured[0].command).toBe('assert.match')
      expect(captured[0].result).toMatchObject({ passed: false })
      expect(captured[0].error).toBeInstanceOf(Error)
    })

    it('records a passed capture when match matches', () => {
      const captured: CapturedAssert[] = []
      patchNodeAssert((c) => captured.push(c))
      expect(() => assert.match('a', /a/)).not.toThrow()
      expect(captured[0].result).toBe('passed')
      expect(captured[0].error).toBeUndefined()
    })

    it('records a failed capture when doesNotMatch matches', () => {
      const captured: CapturedAssert[] = []
      patchNodeAssert((c) => captured.push(c))
      expect(() => assert.doesNotMatch('a', /a/)).toThrow()
      expect(captured[0].command).toBe('assert.doesNotMatch')
      expect(captured[0].result).toMatchObject({ passed: false })
      expect(captured[0].error).toBeInstanceOf(Error)
    })

    it('records a passed capture when doesNotMatch does not match', () => {
      const captured: CapturedAssert[] = []
      patchNodeAssert((c) => captured.push(c))
      expect(() => assert.doesNotMatch('a', /b/)).not.toThrow()
      expect(captured[0].result).toBe('passed')
      expect(captured[0].error).toBeUndefined()
    })

    it('restores the original binding during the call and the wrapper after', () => {
      patchNodeAssert(() => {})
      const wrapped = ASSERT_MUT['throws']
      let duringCall: unknown
      assert.throws(() => {
        duringCall = ASSERT_MUT['throws']
        throw new Error('boom')
      })
      expect(duringCall).toBe(originals['throws'])
      expect(ASSERT_MUT['throws']).toBe(wrapped)
    })

    it('re-installs the wrapper after a failing call', () => {
      patchNodeAssert(() => {})
      const wrapped = ASSERT_MUT['equal']
      expect(() => assert.equal(1, 2)).toThrow()
      expect(ASSERT_MUT['equal']).toBe(wrapped)
    })
  })

  describe('assert target resolution', () => {
    it('stamps the resolved selector on the capture', () => {
      const captured: CapturedAssert[] = []
      patchNodeAssert(
        (c) => captured.push(c),
        undefined,
        () => '#flash'
      )
      assert.equal('logged in', 'logged in')
      expect(captured[0].selector).toBe('#flash')
    })

    it('resolves from the RAW args, not the serialized ones', () => {
      // The adapter recognises an element handle by object identity, which
      // safeSerializeAssertArg destroys — so the resolver must see the originals.
      const handle = { getId: () => 'e1' }
      const seen: unknown[][] = []
      const captured: CapturedAssert[] = []
      patchNodeAssert(
        (c) => captured.push(c),
        undefined,
        (args) => {
          seen.push(args)
          return args[0] === handle ? '#flash' : undefined
        }
      )
      assert.ok(handle)
      expect(seen[0][0]).toBe(handle)
      expect(captured[0].selector).toBe('#flash')
      expect(captured[0].args[0]).not.toBe(handle)
    })

    it('leaves selector absent when the resolver names nothing', () => {
      const captured: CapturedAssert[] = []
      patchNodeAssert(
        (c) => captured.push(c),
        undefined,
        () => undefined
      )
      assert.equal(1, 1)
      expect(captured[0].selector).toBeUndefined()
      expect('selector' in captured[0]).toBe(false)
    })

    it('resolves once per call and reuses it for the failing emit', () => {
      const captured: CapturedAssert[] = []
      const resolve = vi.fn(() => '#flash')
      patchNodeAssert((c) => captured.push(c), undefined, resolve)
      expect(() => assert.equal('a', 'b')).toThrow()
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(captured[0].selector).toBe('#flash')
    })

    it('skips resolution for an assert dropped as non-user-code', () => {
      vi.mocked(getCallSourceFromStack).mockReturnValue(INTERNAL_FRAME)
      const resolve = vi.fn(() => '#flash')
      patchNodeAssert(() => {}, undefined, resolve)
      assert.equal(1, 1)
      expect(resolve).not.toHaveBeenCalled()
    })
  })
})

describe('assertionEmitters', () => {
  const call = {
    command: 'expect.toBe',
    args: ['Goodbye'],
    callerStack: 'stack'
  }

  it('records a pass once, with the command, args and call site it was given', () => {
    const onCommand = vi.fn()
    const { passed } = assertionEmitters(call, onCommand)
    passed()
    passed()
    expect(onCommand).toHaveBeenCalledTimes(1)
    expect(onCommand.mock.calls[0][0]).toMatchObject({
      command: 'expect.toBe',
      args: ['Goodbye'],
      result: 'passed',
      error: undefined,
      callSource: USER_FRAME.callSource
    })
  })

  it('resolves the target from targetArgs when given', () => {
    const onCommand = vi.fn()
    const resolve = vi.fn((args: unknown[]) =>
      args[0] === 'Welcome' ? 'h1' : undefined
    )
    assertionEmitters(
      { ...call, targetArgs: ['Welcome', 'Goodbye'] },
      onCommand,
      resolve
    ).passed()
    expect(onCommand.mock.calls[0][0].selector).toBe('h1')
  })

  it('carries the session a resolver names along with the selector', () => {
    const onCommand = vi.fn()
    assertionEmitters({ ...call, targetArgs: ['Welcome'] }, onCommand, () => ({
      selector: 'h1',
      owner: 'session-b'
    })).passed()
    expect(onCommand.mock.calls[0][0]).toMatchObject({
      selector: 'h1',
      owner: 'session-b'
    })
  })

  it("reads a jest matcher's values and leaves the thrown error untouched when told to", () => {
    const onCommand = vi.fn()
    const thrown = Object.assign(
      new Error('\u001b[31mexpect(received).toBe(expected)\u001b[39m'),
      { matcherResult: { actual: 'Welcome', expected: 'Goodbye' } }
    )
    assertionEmitters({ ...call, rewriteThrown: false }, onCommand).failed(
      thrown
    )
    const row = onCommand.mock.calls[0][0] as CapturedAssert
    expect(row.result).toEqual({
      passed: false,
      actual: 'Welcome',
      expected: 'Goodbye'
    })
    expect(row.error?.message).toBe('expect(received).toBe(expected)')
    expect(row.error).not.toBe(thrown)
    expect(thrown.message).toContain('\u001b[31m')
  })

  it('records nothing for a call user code did not make', () => {
    vi.mocked(getCallSourceFromStack).mockReturnValue(INTERNAL_FRAME)
    const onCommand = vi.fn()
    assertionEmitters(call, onCommand).passed()
    expect(onCommand).not.toHaveBeenCalled()
  })
})

describe('capturedAssertToCommandLog', () => {
  const base: CapturedAssert = {
    command: 'assert.strictEqual',
    args: ['a', 'b'],
    result: undefined,
    error: undefined,
    callSource: '/specs/login.ts:12:3',
    timestamp: 1234
  }

  it('maps the captured shape onto CommandLog with startTime = timestamp', () => {
    const entry = capturedAssertToCommandLog(
      { ...base, result: 'passed', error: undefined },
      'test-1'
    )
    expect(entry).toEqual({
      command: 'assert.strictEqual',
      args: ['a', 'b'],
      result: 'passed',
      timestamp: 1234,
      startTime: 1234,
      callSource: '/specs/login.ts:12:3',
      testUid: 'test-1'
    })
  })

  it('serializes the error to a plain {name, message, stack} object', () => {
    const error = new Error('expected a to be b')
    const entry = capturedAssertToCommandLog({ ...base, error })
    expect(entry.error).toEqual({
      name: 'Error',
      message: 'expected a to be b',
      stack: error.stack
    })
    expect(entry.testUid).toBeUndefined()
  })

  // Without this the row reaches the trace with no `locator` param and the
  // player's element overlay has nothing to box the assertion's target with.
  it('carries the resolved target selector onto the row', () => {
    expect(
      capturedAssertToCommandLog({ ...base, selector: '#flash' }).selector
    ).toBe('#flash')
    expect(capturedAssertToCommandLog(base).selector).toBeUndefined()
  })
})

describe('matcherAssertionToCommandLog', () => {
  it('builds a passing expect.<method> command (default prefix)', () => {
    const entry = matcherAssertionToCommandLog(
      { method: 'toHaveTitle', args: ['The Internet'], passed: true },
      'uid-1'
    )
    expect(entry).toMatchObject({
      command: 'expect.toHaveTitle',
      args: ['The Internet'],
      result: 'passed',
      testUid: 'uid-1'
    })
    expect(entry.error).toBeUndefined()
  })

  it('carries the ANSI-stripped message as the error when failed', () => {
    const entry = matcherAssertionToCommandLog({
      method: 'toHaveText',
      args: ['foo'],
      passed: false,
      message: () => '[31mexpected foo[39m'
    })
    expect(entry.result).toBeUndefined()
    expect(entry.error).toMatchObject({ message: 'expected foo' })
  })

  it('honors a non-default prefix and sanitizes args', () => {
    const entry = matcherAssertionToCommandLog({
      prefix: 'verify',
      method: 'equal',
      args: [/re/, () => 1],
      passed: true
    })
    expect(entry.command).toBe('verify.equal')
    // RegExp → string, function → '[Function]' (via safeSerializeAssertArg).
    expect(entry.args).toEqual(['/re/', '[Function]'])
  })
})
