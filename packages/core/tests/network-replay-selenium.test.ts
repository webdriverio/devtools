import { describe, it, expect, vi } from 'vitest'
import { ORDER_REPLAY_EXPRESSION } from '@wdio/devtools-shared'

import { seleniumOrderPage } from '../src/network-replay-selenium.js'

function fakeDriver(reply: unknown) {
  const bidi = {
    send: vi.fn(async (_command: { method: string; params: unknown }) => reply),
    subscribe: vi.fn(async () => undefined),
    socket: { on: () => {} }
  }
  return { driver: { getBidi: async () => bidi }, bidi }
}

const EVENT = { doc: 1, seq: 1, t: 10, kind: 'timer' as const }

describe('seleniumOrderPage', () => {
  it("runs a step through the adapter's script call and keeps only a valid answer", async () => {
    const run = vi
      .fn<(script: string, args: unknown[]) => Promise<unknown>>()
      .mockResolvedValueOnce({ doc: 5, seen: true, settled: true })
      .mockResolvedValueOnce('not an answer')
    const page = seleniumOrderPage(fakeDriver({}).driver, run)
    const step = { step: 'fire' as const, event: EVENT, doc: 5 }
    expect(await page.step(step)).toEqual({ doc: 5, seen: true, settled: true })
    expect(await page.step(step)).toBeUndefined()
    expect(run).toHaveBeenCalledWith(ORDER_REPLAY_EXPRESSION, [step])
  })

  it("adds and removes the preload over the driver's BiDi connection, whichever shape the reply takes", async () => {
    for (const reply of [{ result: { script: 'p1' } }, { script: 'p1' }]) {
      const { driver, bidi } = fakeDriver(reply)
      const page = seleniumOrderPage(driver, vi.fn())
      expect(await page.addPreloadScript('() => {}')).toBe('p1')
      await page.removePreloadScript('p1')
      expect(bidi.send.mock.calls.map(([c]) => c)).toEqual([
        {
          method: 'script.addPreloadScript',
          params: { functionDeclaration: '() => {}' }
        },
        { method: 'script.removePreloadScript', params: { script: 'p1' } }
      ])
    }
  })

  it('rejects a preload the browser refused or a session without BiDi, so the replay falls back to data only', async () => {
    const refused = seleniumOrderPage(
      fakeDriver({ type: 'error', error: 'unknown command', message: 'no' })
        .driver,
      vi.fn()
    )
    await expect(refused.addPreloadScript('() => {}')).rejects.toThrow(
      'script.addPreloadScript: unknown command no'
    )
    const noId = seleniumOrderPage(fakeDriver({ result: {} }).driver, vi.fn())
    await expect(noId.addPreloadScript('() => {}')).rejects.toThrow(
      'without a script id'
    )
    const noBidi = seleniumOrderPage({}, vi.fn())
    await expect(noBidi.addPreloadScript('() => {}')).rejects.toThrow(
      'no WebDriver BiDi'
    )
  })
})
