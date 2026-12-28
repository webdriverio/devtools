import { describe, expect, it } from 'vitest'

import { toCommandError } from '../src/assert-capture.js'
import { serializeCommandError } from '../src/command-error.js'

const decorated = (message: string) =>
  Object.assign(new Error(message), { name: 'unknown error' })

describe('serializeCommandError', () => {
  // The Errors tab shows this text, and every other adapter shows the browser's own.
  it("strips webdriver's request context from a driver error", () => {
    const error = decorated(
      'WebDriverError: net::ERR_FAILED at /broken when running "http://127.0.0.1:4444/session/abc/url" with method "POST"'
    )
    expect(serializeCommandError(error)).toMatchObject({
      name: 'unknown error',
      message: 'net::ERR_FAILED at /broken'
    })
  })

  it('also when the decoration carries the command arguments', () => {
    const error = decorated(
      'WebDriverError: no such element: #x when running "http://127.0.0.1:4444/session/abc/element" with method "POST" and args {"using":"css selector","value":"#x"}'
    )
    expect(serializeCommandError(error)?.message).toBe('no such element: #x')
  })

  // Regression: the test's copy of the failure kept the context, so it was taken for a second one and blamed on the step before.
  it("reads the same on the test that failed, also from Cucumber's text", () => {
    const text =
      'WebDriverError: element not interactable when running "element/e1/click" with method "POST"'
    const row = serializeCommandError(decorated(text))
    expect(row?.message).toBe('element not interactable')
    for (const error of [decorated(text), `${text}\n    at click (a.js:1:1)`]) {
      expect(toCommandError(error)?.message).toBe(row?.message)
    }
  })

  it('leaves any other message as it is', () => {
    expect(serializeCommandError(new Error('Timeout of 5000ms'))).toMatchObject(
      { name: 'Error', message: 'Timeout of 5000ms' }
    )
    expect(serializeCommandError(undefined)).toBeUndefined()
  })
})
