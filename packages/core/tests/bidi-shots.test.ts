import { afterEach, describe, expect, it, vi } from 'vitest'
import { bidiShots, OpenDialogs, seleniumShots } from '../src/bidi-shots.js'
import { SNAPSHOT_DRIVER_PROBE_TIMEOUT_MS } from '../src/with-timeout.js'

const session = (send: () => Promise<Record<string, unknown>>) => ({
  send: vi.fn(send),
  dialogs: new OpenDialogs(),
  context: async () => 'window-1',
  classic: vi.fn(async () => 'CLASSIC')
})

afterEach(() => void vi.useRealTimers())

describe('bidiShots', () => {
  it("takes the current window's screenshot", async () => {
    const s = session(async () => ({ data: 'SHOT' }))
    expect(await bidiShots(s).request()).toBe('SHOT')
    expect(s.send).toHaveBeenCalledWith('browsingContext.captureScreenshot', {
      context: 'window-1'
    })
  })

  it('sends none while a dialog is open and gives one up when a dialog opens', async () => {
    const s = session(() => new Promise(() => {}))
    const shots = bidiShots(s)
    const pending = shots.request()
    await vi.waitFor(() => expect(s.send).toHaveBeenCalledTimes(1))
    s.dialogs.opened('window-1')
    expect(await pending).toBeUndefined()
    expect(await shots.request()).toBeUndefined()
    expect(s.send).toHaveBeenCalledTimes(1)
    s.dialogs.closed('window-1')
    void shots.request()
    await vi.waitFor(() => expect(s.send).toHaveBeenCalledTimes(2))
  })

  it('falls back to the classic call when the browser refuses', async () => {
    const s = session(async () => {
      throw new Error('unknown command')
    })
    expect(await bidiShots(s).request()).toBe('CLASSIC')
  })

  // Regression: a WebdriverIO click that returned while its page still loaded had no picture.
  it('takes it once more when a page load replaced the page under it and there is no classic call', async () => {
    const { classic: _classic, ...s } = session(async () => {
      if (s.send.mock.calls.length === 1) {
        throw new Error('Cannot find context with specified id')
      }
      return { data: 'NEW PAGE' }
    })
    expect(await bidiShots(s).request()).toBe('NEW PAGE')
    s.send.mockRejectedValue(new Error('no such frame'))
    expect(await bidiShots(s).request()).toBeUndefined()
    expect(s.send).toHaveBeenCalledTimes(4)
  })

  it('stops asking a browser that left one unanswered', async () => {
    vi.useFakeTimers()
    const s = session(() => new Promise(() => {}))
    const shots = bidiShots(s)
    const first = shots.request(true)
    await vi.advanceTimersByTimeAsync(SNAPSHOT_DRIVER_PROBE_TIMEOUT_MS)
    expect(await first).toBeUndefined()
    expect(await shots.request(true)).toBe('CLASSIC')
    expect(s.send).toHaveBeenCalledTimes(1)
  })

  // Regression: a find with a long implicit wait held the window's read past the limit, and every later row lost its BiDi shot.
  it('waits out a find that holds the driver, and keeps asking over BiDi', async () => {
    vi.useFakeTimers()
    const s = session(async () => ({ data: 'SHOT' }))
    const find = SNAPSHOT_DRIVER_PROBE_TIMEOUT_MS * 2
    const shots = bidiShots({
      ...s,
      context: () =>
        new Promise((resolve) => setTimeout(resolve, find, 'window-1'))
    })
    const rows = [shots.request(true)]
    await vi.advanceTimersByTimeAsync(find)
    rows.push(shots.request(true))
    await vi.advanceTimersByTimeAsync(find)
    expect(await Promise.all(rows)).toEqual(['SHOT', 'SHOT'])
    expect(s.classic).not.toHaveBeenCalled()
  })
})

describe('seleniumShots', () => {
  const calls = { context: async () => 'window-1' }

  it.each([
    ['a driver without BiDi', {}],
    [
      'a session created without a websocket',
      { getBidi: () => Promise.reject(new Error('no webSocketUrl')) }
    ],
    [
      'a browser that reports no dialogs',
      {
        getBidi: async () => ({
          send: async () => ({ type: 'error', error: 'invalid argument' }),
          subscribe: async () => {},
          socket: { on: () => {} }
        })
      }
    ]
  ])('offers none for %s', async (_what, driver) => {
    expect(await seleniumShots(driver, {}, calls)).toBeUndefined()
  })
})
