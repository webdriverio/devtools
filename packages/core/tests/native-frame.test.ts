import { describe, expect, it, vi } from 'vitest'
import type { ActionSnapshot } from '@wdio/devtools-shared'
import { captureActionSnapshot } from '../src/action-snapshot.js'
import { TestCapture } from '../src/test-capture.js'

const frame = {
  command: 'click',
  timestamp: 1,
  screenshot: 'AA',
  elements: [{ selector: 'Settings' }]
}

function fixture() {
  let session: string | undefined = 'first'
  const test = new TestCapture(() => session)
  const pending: Promise<void>[] = []
  const snapshots: ActionSnapshot[] = []
  const end = (capture = async (): Promise<ActionSnapshot> => frame) =>
    test.captureEndFrame(
      [{ command: 'click', timestamp: test.startWallTime + 1, args: [] }],
      pending,
      snapshots,
      capture,
      (error) => {
        throw error
      }
    )
  const read = vi.fn(async () => null)
  const queue = (command = 'getText', changesPage = false) =>
    test.queue(command, 2, changesPage, snapshots, pending, read)
  return {
    test,
    end,
    read,
    queue,
    setSession: (id?: string) => {
      session = id
    }
  }
}

describe('a native end frame in the next test', () => {
  it.each(['click', 'waitUntil'])(
    'never reuses a frame after %s',
    async (command) => {
      const { test, end, read, queue } = fixture()
      await end()
      test.reset()
      await queue(command, command === 'click')
      await queue()
      expect(read).toHaveBeenCalledWith(undefined)
      expect(read).not.toHaveBeenCalledWith(expect.anything())
    }
  )

  it('drops the frame on a wait between tests', async () => {
    const { test, end, read, queue } = fixture()
    test.awaitingInitialFrame = false
    await end()
    await queue('waitUntil')
    test.reset()
    await queue()
    expect(read).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it.each(['second', undefined])(
    'takes a full capture on a session or context switch to %s',
    async (id) => {
      const { test, end, read, queue, setSession } = fixture()
      await end()
      setSession(id)
      test.reset()
      await queue()
      expect(read).toHaveBeenCalledExactlyOnceWith(undefined)
    }
  )

  it('rejects a screenshot with no native elements', async () => {
    const { test, end, read, queue } = fixture()
    await end(async () => ({ ...frame, elements: [] }))
    test.reset()
    await queue()
    expect(read).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('ignores an end frame that settles after the next test has started', async () => {
    const { test, end, read, queue } = fixture()
    const stale = Promise.withResolvers<ActionSnapshot>()
    const recording = end(() => stale.promise)
    await Promise.resolve()
    test.reset()
    stale.resolve(frame)
    await recording
    await queue()
    expect(read).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('disables a failed check only for its session', async () => {
    const { test, end, queue, read, setSession } = fixture()
    await end()
    test.reset()
    await test.queue('getText', 2, false, [], [], async (check) => {
      expect(check?.snapshot).toBe(frame)
      check?.disable()
      return frame
    })
    await end()
    test.reset()
    await queue()
    expect(read).toHaveBeenCalledExactlyOnceWith(undefined)
    setSession('new')
    await end()
    test.reset()
    await queue()
    expect(read).toHaveBeenLastCalledWith(
      expect.objectContaining({ snapshot: frame })
    )
  })

  it('does not carry a frame through an empty test', async () => {
    const { test, end, read, queue } = fixture()
    await end()
    test.reset()
    test.reset()
    await queue()
    expect(read).toHaveBeenCalledExactlyOnceWith(undefined)
  })
})

describe('checking a native end frame', () => {
  it.each(['changed', undefined])(
    'takes a full capture when the check returns %s',
    async (image) => {
      const disable = vi.fn()
      const getPageSource = vi.fn(async () => '<hierarchy />')
      const takeScreenshot = vi
        .fn(async (): Promise<string | undefined> => 'fresh')
        .mockResolvedValueOnce(image)
      const snap = await captureActionSnapshot({
        previousEnd: { snapshot: frame, disable },
        takeScreenshot,
        getPageSource,
        command: 'getText',
        timestamp: 3,
        trigger: 'action',
        platform: 'android'
      })
      expect(disable).toHaveBeenCalledTimes(image ? 0 : 1)
      expect(getPageSource).toHaveBeenCalledOnce()
      expect(snap?.screenshot).toBe('fresh')
      expect(snap?.elements).not.toEqual(frame.elements)
    }
  )

  it('does not reuse a frame for a wait poll', async () => {
    const getPageSource = vi.fn(async () => '<hierarchy />')
    await captureActionSnapshot({
      previousEnd: { snapshot: frame, disable: vi.fn() },
      takeScreenshot: async () => frame.screenshot,
      getPageSource,
      command: 'getText',
      trigger: 'wait-poll',
      platform: 'android'
    })
    expect(getPageSource).toHaveBeenCalledOnce()
  })
})
