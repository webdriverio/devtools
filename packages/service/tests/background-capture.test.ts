import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const activity = vi.hoisted(() => vi.fn())
const dialogs = vi.hoisted(() => vi.fn())
vi.mock('../src/bidi-listeners.js', () => ({
  pageActivitySince: activity,
  openDialogs: dialogs
}))
const webdriverGet = vi.hoisted(() => vi.fn(async () => 'window-1'))
const webdriverExecute = vi.hoisted(() => vi.fn())
vi.mock('@wdio/devtools-core', async (original) => ({
  ...(await original<object>()),
  webdriverGet,
  webdriverExecute
}))

import { OpenDialogs } from '@wdio/devtools-core'
import {
  backgroundShots,
  DeferredRead,
  pageLoaded
} from '../src/background-capture.js'
import { SessionCapturer } from '../src/session.js'

const bidiBrowser = (over: Record<string, unknown> = {}) => {
  const send = vi.fn(async () => ({ result: { data: 'SHOT' } }))
  return {
    send,
    browser: {
      isBidi: true,
      sessionId: 's1',
      capabilities: { browserName: 'chrome', browserVersion: '159.0.0.0' },
      options: { hostname: 'localhost', port: 4444 },
      _bidiHandler: { send },
      execute: vi.fn(async () => null),
      takeScreenshot: vi.fn(async () => 'CLASSIC'),
      getUrl: vi.fn(async () => 'https://example.com'),
      ...over
    } as unknown as WebdriverIO.Browser
  }
}

describe('backgroundShots', () => {
  it("takes the current window's screenshot over BiDi, once per page state", async () => {
    const { browser, send } = bidiBrowser()
    expect(await backgroundShots(browser)!.request()).toBe('SHOT')
    expect(send).toHaveBeenCalledWith({
      method: 'browsingContext.captureScreenshot',
      params: { context: 'window-1' }
    })
    expect(backgroundShots(browser)).toBe(backgroundShots(browser))
  })

  it('asks the new session after reloadSession, which keeps the browser object', async () => {
    const { browser } = bidiBrowser({ _bidiHandler: undefined })
    const bidi = (answer: string) => ({
      send: vi.fn(async () => ({ result: { data: answer } }))
    })
    Object.assign(browser, { _bidiHandler: bidi('OLD') })
    expect(await backgroundShots(browser)!.request()).toBe('OLD')

    Object.assign(browser, { sessionId: 's2', _bidiHandler: bidi('NEW') })
    expect(await backgroundShots(browser)!.request()).toBe('NEW')
  })

  it('asks for none while a dialog is open, since the page would never answer', async () => {
    const { browser, send } = bidiBrowser()
    const open = new OpenDialogs()
    open.opened('window-1')
    dialogs.mockReturnValueOnce(open)
    expect(await backgroundShots(browser)!.request()).toBeUndefined()
    expect(send).not.toHaveBeenCalled()
  })

  it('takes the classic call when the browser refuses the BiDi one', async () => {
    const send = vi.fn(async () => {
      throw new Error('unknown command')
    })
    const { browser } = bidiBrowser({ _bidiHandler: { send } })
    webdriverGet
      .mockResolvedValueOnce('window-1')
      .mockResolvedValueOnce('CLASSIC')
    expect(await backgroundShots(browser)!.request()).toBe('CLASSIC')
  })

  it.each([
    ['a session without BiDi', { isBidi: false }],
    [
      'a WebdriverIO that hides its BiDi connection',
      { _bidiHandler: undefined }
    ],
    ['an unknown driver address', { options: {} }],
    [
      'a Chrome that never answers BiDi for popups',
      { capabilities: { browserName: 'chrome', browserVersion: '156.0.0.0' } }
    ]
  ])('leaves %s to the classic call', (_what, over) => {
    expect(backgroundShots(bidiBrowser(over).browser)).toBeUndefined()
  })
})

describe('with fake timers', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  // Regression: a test's trace could be written while the first of two reads still ran.
  it('waits for a read started earlier too', async () => {
    const reads = new DeferredRead()
    const done: string[] = []
    let end = () => {}
    reads.schedule(async () => {
      await new Promise<void>((resolve) => (end = resolve))
      done.push('first')
    }, 1000)
    reads.schedule(async () => void done.push('second'), 1000)
    const flushed = reads.flush()
    await Promise.resolve()
    end()
    await flushed
    expect(done).toEqual(['second', 'first'])
    expect(reads.flush()).toBeUndefined()
  })

  it('reads after the delay, or at once when flushed, and never twice', async () => {
    const deferred = new DeferredRead()
    const read = vi.fn(async () => {})
    expect(deferred.flush()).toBeUndefined()
    deferred.schedule(read, 500)
    await vi.advanceTimersByTimeAsync(499)
    expect(read).not.toHaveBeenCalled()
    await deferred.flush()
    await vi.advanceTimersByTimeAsync(500)
    expect(read).toHaveBeenCalledTimes(1)
    deferred.schedule(read, 500)
    await vi.advanceTimersByTimeAsync(500)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['at once when the click asked for nothing', ['none'], 0],
    [
      'until what it asked for has loaded and nothing follows',
      ['loading', 'loading', 'done'],
      70
    ],
    ['no longer than the limit', ['loading'], 500]
  ])('a trace waits %s', async (_what, answers, waited) => {
    let call = 0
    activity.mockImplementation(
      () => answers[Math.min(call++, answers.length - 1)]
    )
    const at = Date.now()
    const loaded = pageLoaded(bidiBrowser().browser, {
      startedAt: at - 20,
      endedAt: at
    }).then(() => Date.now() - at)
    await vi.advanceTimersByTimeAsync(600)
    expect(await loaded).toBe(waited)
  })
})

describe('a live command row', () => {
  const row = (capturer: SessionCapturer) => capturer.commandsLog.at(-1)!

  it('is sent before its screenshot, which reaches the row an assertion made of it', async () => {
    const { browser, send } = bidiBrowser()
    let answer!: () => void
    send.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ result: { data: 'SHOT' } })
        })
    )
    const capturer = new SessionCapturer()
    const sent = vi.spyOn(capturer, 'sendUpstream' as never)
    await capturer.afterCommand(
      browser,
      'getElementText',
      ['e1'],
      'Hi',
      undefined
    )
    expect(row(capturer).screenshot).toBeUndefined()

    capturer.coalesceAssertionIntoLastRead(
      { command: 'expect.toHaveText', args: ['Hi'], timestamp: 1 } as never,
      () => true
    )
    await vi.waitFor(() => expect(send).toHaveBeenCalled())
    const settled = capturer.settleBackground()
    answer()
    await settled

    expect(row(capturer)).toMatchObject({
      command: 'expect.toHaveText',
      screenshot: 'SHOT'
    })
    expect(sent).toHaveBeenLastCalledWith(
      'replaceCommand',
      expect.objectContaining({
        command: expect.objectContaining({
          command: 'expect.toHaveText',
          screenshot: 'SHOT'
        })
      })
    )
    expect(browser.takeScreenshot).not.toHaveBeenCalled()
  })

  it("reads a click's timings without holding the test up, and before the page changes again", async () => {
    webdriverExecute.mockResolvedValue({
      navigation: { url: 'https://example.com', timing: {} }
    })
    const { browser } = bidiBrowser()
    const capturer = new SessionCapturer()
    const at = performance.now()
    await capturer.afterCommand(
      browser,
      'elementClick',
      ['e1'],
      undefined,
      undefined
    )
    expect(performance.now() - at).toBeLessThan(400)
    expect(row(capturer).performance).toBeUndefined()

    await capturer.settleBackground()
    expect(row(capturer).performance).toBeDefined()
  })

  it('takes no screenshot in trace mode, whose pictures are its snapshots', async () => {
    const { browser, send } = bidiBrowser()
    const capturer = new SessionCapturer()
    capturer.traceMode = 'trace'
    await capturer.afterCommand(
      browser,
      'getElementText',
      ['e1'],
      'Hi',
      undefined
    )
    await capturer.settleBackground()
    expect(send).not.toHaveBeenCalled()
    expect(browser.takeScreenshot).not.toHaveBeenCalled()
  })
})
