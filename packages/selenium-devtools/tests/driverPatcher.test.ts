import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  isInputDispatchInFlight,
  orderedReplay,
  type OrderedReplay
} from '@wdio/devtools-core'
import {
  isWebElementLike,
  makeWrappedMethod,
  safeSerialize,
  webElementSummary,
  getDriverOriginals,
  getElementOriginals
} from '../src/driverPatcher.js'
import { patchActions } from '../src/helpers/actions-patcher.js'
import { getCallSourceFromStack } from '../src/helpers/utils.js'
import type * as UtilsModule from '../src/helpers/utils.js'
import type { CapturedCommand, DriverPatcherHooks } from '../src/types.js'

// Mocked where core keeps its process's replay, so core's own helpers run against it.
vi.mock('../../core/src/network-replay.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  orderedReplay: vi.fn(() => undefined)
}))

vi.mock('../src/helpers/utils.js', async (importOriginal) => ({
  ...(await importOriginal<typeof UtilsModule>()),
  getCallSourceFromStack: vi.fn(() => ({ callSource: 'spec.ts:1' }))
}))

describe('isWebElementLike', () => {
  it('detects an object with getId + click as a WebElement', () => {
    const el = { getId: () => 'a', click: () => {} }
    expect(isWebElementLike(el)).toBe(true)
  })

  it('rejects plain objects without click/getId', () => {
    expect(isWebElementLike({ foo: 'bar' })).toBe(false)
    expect(isWebElementLike({ getId: () => 'a' })).toBe(false)
    expect(isWebElementLike({ click: () => {} })).toBe(false)
  })

  it('rejects primitives and null/undefined', () => {
    // The function uses && chaining so it returns the raw falsy value for
    // null/undefined inputs — assert falsy rather than strict false.
    expect(isWebElementLike(null)).toBeFalsy()
    expect(isWebElementLike(undefined)).toBeFalsy()
    expect(isWebElementLike(42)).toBeFalsy()
    expect(isWebElementLike('not-an-element')).toBeFalsy()
    expect(isWebElementLike(true)).toBeFalsy()
  })
})

describe('webElementSummary', () => {
  it('uses the resolved id_ value when present', () => {
    expect(webElementSummary({ id_: { _value: 'elem-1' } })).toBe(
      '<WebElement id=elem-1>'
    )
    expect(webElementSummary({ id_: { value: 'elem-2' } })).toBe(
      '<WebElement id=elem-2>'
    )
  })

  it('falls back to a bare summary when id is not resolved', () => {
    expect(webElementSummary({})).toBe('<WebElement>')
    expect(webElementSummary({ id_: undefined })).toBe('<WebElement>')
    expect(webElementSummary(null)).toBe('<WebElement>')
  })
})

describe('safeSerialize', () => {
  it('passes primitives through unchanged', () => {
    expect(safeSerialize(42)).toBe(42)
    expect(safeSerialize('hi')).toBe('hi')
    expect(safeSerialize(true)).toBe(true)
  })

  it('preserves null and undefined', () => {
    expect(safeSerialize(null)).toBe(null)
    expect(safeSerialize(undefined)).toBe(undefined)
  })

  it('summarizes functions as [Function]', () => {
    expect(safeSerialize(() => 1)).toBe('[Function]')
    expect(safeSerialize(function named() {})).toBe('[Function]')
  })

  it('summarizes single WebElement-like values', () => {
    const el = { getId: () => 'a', click: () => {}, id_: { _value: 'x' } }
    expect(safeSerialize(el)).toBe('<WebElement id=x>')
  })

  it('summarizes a homogeneous WebElement[] as <WebElement[]> (count: N)', () => {
    const el = { getId: () => 'a', click: () => {} }
    expect(safeSerialize([el, el, el])).toBe('<WebElement[]> (count: 3)')
  })

  it('formats a Selenium "By" locator as "By.<using>(<value>)"', () => {
    expect(safeSerialize({ using: 'css selector', value: '.btn' })).toBe(
      'By.css selector(".btn")'
    )
    expect(safeSerialize({ using: 'id', value: 'main' })).toBe('By.id("main")')
  })

  it('recursively serializes plain arrays', () => {
    expect(safeSerialize([1, 'a', null, undefined])).toEqual([
      1,
      'a',
      null,
      undefined
    ])
  })

  it('mixed array with one non-element falls back to per-item serialize', () => {
    const el = { getId: () => 'a', click: () => {} }
    expect(safeSerialize([el, 'plain'])).toEqual(['<WebElement>', 'plain'])
  })

  it('JSON-roundtrips plain objects', () => {
    expect(safeSerialize({ a: 1, b: 'two', c: [true] })).toEqual({
      a: 1,
      b: 'two',
      c: [true]
    })
  })

  it('falls back to String() for objects that cannot serialize (cyclic)', () => {
    const cyclic: any = { name: 'me' }
    cyclic.self = cyclic
    const out = safeSerialize(cyclic)
    expect(typeof out).toBe('string')
    expect(out).toContain('[object')
  })
})

describe('getDriverOriginals / getElementOriginals', () => {
  it('return objects (the in-memory pristine-prototype stash)', () => {
    const d = getDriverOriginals()
    const e = getElementOriginals()
    expect(typeof d).toBe('object')
    expect(typeof e).toBe('object')
    expect(d).not.toBeNull()
    expect(e).not.toBeNull()
  })
})

describe('patchActions', () => {
  // A fresh class per test: patching marks the prototype, so a shared one would
  // keep the first test's hooks.
  function fakeDriverClass() {
    class FakeActions {
      constructor(
        private readonly executor_: unknown,
        private readonly fails = false
      ) {}
      async perform() {
        if (this.fails) {
          throw new Error('stale element')
        }
        return this.executor_
      }
    }
    return class FakeDriver {
      actions(options?: { fails?: boolean }) {
        return new FakeActions(this, options?.fails)
      }
    }
  }

  function hooksWith(
    afterActions = vi.fn(),
    onCommand = vi.fn()
  ): DriverPatcherHooks {
    return {
      onDriverCreated: () => {},
      onCommand,
      afterActions
    } as unknown as DriverPatcherHooks
  }

  it('reports the owning driver once a sequence performs, with no command row', async () => {
    const FakeDriver = fakeDriverClass()
    const afterActions = vi.fn()
    const onCommand = vi.fn()
    patchActions(FakeDriver, hooksWith(afterActions, onCommand))
    const driver = new FakeDriver()

    await driver.actions().perform()

    expect(afterActions).toHaveBeenCalledTimes(1)
    expect(afterActions.mock.calls[0]![0]).toBe(driver)
    expect(onCommand).not.toHaveBeenCalled()
  })

  it('still reports a sequence that moved the page before it failed, and rethrows its error', async () => {
    const FakeDriver = fakeDriverClass()
    const afterActions = vi.fn()
    patchActions(FakeDriver, hooksWith(afterActions))
    const driver = new FakeDriver()

    await expect(driver.actions({ fails: true }).perform()).rejects.toThrow(
      'stale element'
    )
    expect(afterActions).toHaveBeenCalledTimes(1)
    expect(afterActions.mock.calls[0]![0]).toBe(driver)
  })

  it('wraps perform once however often it is patched', async () => {
    const FakeDriver = fakeDriverClass()
    const afterActions = vi.fn()
    patchActions(FakeDriver, hooksWith(afterActions))
    patchActions(FakeDriver, hooksWith(afterActions))

    await new FakeDriver().actions().perform()

    expect(afterActions).toHaveBeenCalledTimes(1)
  })

  it('holds an input window while a sequence performs, and closes it after a failure too', async () => {
    const FakeDriver = fakeDriverClass()
    patchActions(FakeDriver, hooksWith())
    const driver = new FakeDriver()

    const pending = driver.actions().perform()
    expect(isInputDispatchInFlight()).toBe(true)
    await pending
    expect(isInputDispatchInFlight()).toBe(false)

    await expect(driver.actions({ fails: true }).perform()).rejects.toThrow()
    expect(isInputDispatchInFlight()).toBe(false)
  })

  it('in an ordered replay, releases what the page saw up to its next input before the sequence is sent', async () => {
    const steps: string[] = []
    vi.mocked(orderedReplay).mockReturnValue({
      beforeUnplacedInput: async () => {
        steps.push('released up to the next input')
      }
    } as unknown as OrderedReplay) // only beforeUnplacedInput is called here
    class FakeActions {
      async perform() {
        steps.push('actions sent')
      }
    }
    class FakeDriver {
      actions() {
        return new FakeActions()
      }
    }
    patchActions(FakeDriver, hooksWith())

    await new FakeDriver().actions().perform()

    expect(steps).toEqual(['released up to the next input', 'actions sent'])
    vi.mocked(orderedReplay).mockReturnValue(undefined)
  })
})

describe('makeWrappedMethod', () => {
  beforeEach(() => {
    vi.mocked(getCallSourceFromStack).mockClear()
  })

  function wrapGet(observesPage: boolean) {
    const original = vi.fn(() => 'page-title')
    const onCommand = vi.fn<(cmd: CapturedCommand) => void>()
    const hooks = {
      onDriverCreated: () => {},
      onCommand,
      observesPage: () => observesPage
    } as unknown as DriverPatcherHooks
    const wrapped = makeWrappedMethod(original, 'get', false, hooks)
    return { original, onCommand, wrapped }
  }

  it('in telemetry, skips the stack walk and serialization but still calls the original and reports the command', () => {
    const { original, onCommand, wrapped } = wrapGet(false)

    const out = wrapped('https://example.test', { using: 'id', value: 'a' })

    expect(out).toBe('page-title')
    expect(original).toHaveBeenCalledWith('https://example.test', {
      using: 'id',
      value: 'a'
    })
    expect(getCallSourceFromStack).not.toHaveBeenCalled()
    expect(onCommand).toHaveBeenCalledTimes(1)
    expect(onCommand.mock.calls[0]![0]).toMatchObject({
      command: 'get',
      args: [],
      result: undefined
    })
  })

  it('with the page observed, walks the stack and reports the serialized args and result', () => {
    const { original, onCommand, wrapped } = wrapGet(true)

    const out = wrapped('https://example.test')

    expect(out).toBe('page-title')
    expect(original).toHaveBeenCalledWith('https://example.test')
    expect(getCallSourceFromStack).toHaveBeenCalled()
    expect(onCommand.mock.calls[0]![0]).toMatchObject({
      command: 'get',
      args: ['https://example.test'],
      callSource: 'spec.ts:1',
      result: 'page-title'
    })
  })
})
