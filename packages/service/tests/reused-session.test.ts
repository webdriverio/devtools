import { afterEach, describe, expect, it, vi } from 'vitest'
import { KEPT_SESSION_CLEAN, RUNNER_ENV } from '@wdio/devtools-shared'

import {
  reportKeptSessionClean,
  resetReusedSession
} from '../src/reused-session.js'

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

describe('reportKeptSessionClean', () => {
  const realSend = process.send
  afterEach(() => {
    process.send = realSend
    vi.unstubAllEnvs()
  })

  it('tells the launcher a kept session is clean, and waits until the message is sent', async () => {
    vi.stubEnv(RUNNER_ENV.KEPT_SESSION, '1')
    let sent: unknown
    let delivered: (() => void) | undefined
    process.send = vi.fn((message: unknown, callback: () => void) => {
      sent = message
      delivered = callback
      return true
    }) as unknown as typeof process.send

    let settled = false
    const reporting = reportKeptSessionClean().then(() => {
      settled = true
    })
    await Promise.resolve()
    expect(sent).toEqual({ name: KEPT_SESSION_CLEAN })
    expect(settled).toBe(false)

    delivered?.()
    await reporting
    expect(settled).toBe(true)
  })

  it('sends nothing from a worker whose session is not kept', async () => {
    vi.stubEnv(RUNNER_ENV.KEPT_SESSION, '')
    process.send = vi.fn() as unknown as typeof process.send

    await reportKeptSessionClean()

    expect(process.send).not.toHaveBeenCalled()
  })

  it('carries on when the message cannot be sent', async () => {
    vi.stubEnv(RUNNER_ENV.KEPT_SESSION, '1')
    process.send = vi.fn(() => {
      throw new Error('channel closed')
    }) as unknown as typeof process.send

    await expect(reportKeptSessionClean()).resolves.toBeUndefined()
  })
})
