import { describe, expect, it, vi } from 'vitest'

import { resetReusedSession } from '../src/reused-session.js'

function browserWith(handles: string[]) {
  const calls: string[] = []
  const record =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push(
        args.length && typeof args[0] !== 'function'
          ? `${name}(${String(args[0])})`
          : name
      )
      return name === 'getWindowHandles' ? handles : undefined
    }
  const browser = {
    getWindowHandles: vi.fn(record('getWindowHandles')),
    switchToWindow: vi.fn(record('switchToWindow')),
    closeWindow: vi.fn(record('closeWindow')),
    execute: vi.fn(record('execute')),
    deleteCookies: vi.fn(record('deleteCookies')),
    url: vi.fn(record('url'))
  } as unknown as WebdriverIO.Browser
  return { browser, calls }
}

describe('resetReusedSession', () => {
  it("clears every window's storage, closes the extra ones, deletes cookies and leaves one blank page", async () => {
    const { browser, calls } = browserWith(['main', 'popup'])

    await resetReusedSession(browser)

    // A popup's storage is cleared from its own page before it closes.
    expect(calls).toEqual([
      'getWindowHandles',
      'switchToWindow(popup)',
      'execute',
      'closeWindow',
      'switchToWindow(main)',
      'execute',
      'deleteCookies',
      'url(about:blank)'
    ])
  })

  it('lets the run go ahead when the browser refuses part of the reset', async () => {
    const { browser } = browserWith(['main'])
    vi.mocked(browser.deleteCookies).mockRejectedValue(
      new Error('no such window')
    )

    await expect(resetReusedSession(browser)).resolves.toBeUndefined()
  })
})
