import { beforeEach, describe, expect, it, vi } from 'vitest'

const log = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn()
}))
vi.mock('@wdio/logger', () => ({ default: vi.fn(() => log) }))
vi.mock('ws')

import { SessionCapturer } from '../src/session.js'

const failingWith = (message: string) =>
  ({
    isBidi: true,
    execute: vi.fn().mockRejectedValue(new Error(message)),
    getUrl: vi.fn().mockResolvedValue('https://example.com')
  }) as never

describe('what a failed read of the page logs', () => {
  beforeEach(() => vi.clearAllMocks())

  // Regression: a click that opens a page printed an error in the test's output.
  it('is no error when the page was replaced meanwhile', async () => {
    await new SessionCapturer({ captureOutput: false }).captureTrace(
      failingWith(
        'WebDriver Bidi command "script.callFunction" failed with error: unknown error - Cannot find context with specified id'
      )
    )
    expect(log.error).not.toHaveBeenCalled()
    expect(log.info).toHaveBeenCalledWith('The page changed while it was read')
  })

  it('is an error for anything else', async () => {
    await new SessionCapturer({ captureOutput: false }).captureTrace(
      failingWith('disconnected')
    )
    expect(log.error).toHaveBeenCalledWith(
      'Failed to capture trace: disconnected'
    )
  })
})
