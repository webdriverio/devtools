// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'

import { crossfade } from '../src/utils/crossfade.js'

const motion = (reduced: boolean) =>
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))

const transitions = (start: unknown) =>
  Object.assign(document, { startViewTransition: start })

afterEach(() => {
  vi.unstubAllGlobals()
  transitions(undefined)
})

describe('crossfade', () => {
  it('makes the change inside a view transition, done once the change is', async () => {
    motion(false)
    const start = vi.fn((update: () => Promise<void>) => ({
      ready: Promise.reject(new Error('skipped by the next one')),
      updateCallbackDone: update()
    }))
    transitions(start)
    const update = vi.fn()

    await crossfade(update)

    expect(start).toHaveBeenCalledOnce()
    expect(update).toHaveBeenCalledOnce()
  })

  it.each([
    ['the browser has none', false, undefined],
    ['reduced motion is asked for', true, vi.fn()]
  ])('makes the change at once when %s', async (_, reduced, start) => {
    motion(reduced)
    transitions(start)
    const update = vi.fn()

    await crossfade(update)

    expect(update).toHaveBeenCalledOnce()
    if (start) {
      expect(start).not.toHaveBeenCalled()
    }
  })
})
