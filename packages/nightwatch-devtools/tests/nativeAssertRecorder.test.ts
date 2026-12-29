import { describe, expect, it, vi } from 'vitest'
import type { NightwatchBrowser } from '../src/types.js'
import type * as Utils from '../src/helpers/utils.js'

vi.mock('../src/helpers/utils.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Utils>()),
  getCallSourceFromStack: () => ({
    filePath: '/spec.js',
    callSource: 'spec.js:1'
  })
}))

import { NativeAssertRecorder } from '../src/helpers/nativeAssertRecorder.js'
import type { SessionCapturer } from '../src/session.js'

type Done = (result: unknown, instance: unknown) => unknown

/** A namespace that ends each assertion as Nightwatch does, through its last argument. */
function recorded(method: string, ...args: unknown[]) {
  const seen: unknown[][] = []
  const browser = {
    assert: {
      [method]: (...given: unknown[]) => {
        seen.push(given)
        const done = given[given.length - 1]
        return typeof done === 'function'
          ? (done as Done)({ passed: false }, { result: { value: 'Wrong!' } })
          : undefined
      }
    }
  }
  const recorder = new NativeAssertRecorder(
    { commandsLog: [] } as unknown as SessionCapturer,
    () => ({ uid: 't' }),
    () => 0
  )
  recorder.wrapNamespaces(browser as unknown as NightwatchBrowser)
  browser.assert[method]!(...args)
  return { call: recorder.drain()[0]!, given: seen[0]! }
}

describe('NativeAssertRecorder', () => {
  // Regression: Nightwatch's message says "does not contain", so the text the page showed was lost.
  it('keeps the text an assertion about a part of it read', () => {
    expect(recorded('textContains', '#flash', 'Welcome').call).toMatchObject({
      args: ['#flash', 'Welcome'],
      read: 'Wrong!'
    })
  })

  it("still runs the test's own callback", () => {
    const own = vi.fn()
    expect(recorded('textContains', '#flash', 'x', own).call.read).toBe(
      'Wrong!'
    )
    expect(own).toHaveBeenCalledOnce()
  })

  it('passes any other assertion on as it was called', () => {
    expect(recorded('equal', 1, 2).given).toEqual([1, 2])
  })
})
