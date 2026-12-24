import type { ReactiveControllerHost } from 'lit'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SPEEDS, StoryPlayer } from '../src/components/studio/player.js'
import type { StoryStep } from '../src/components/studio/story.js'

const host = {
  addController: () => {},
  requestUpdate: () => {}
} as unknown as ReactiveControllerHost

const took = (ms: number) =>
  ({ command: { startTime: 1000, timestamp: 1000 + ms } }) as StoryStep

/** A player over steps that took `ms` each, and the times they came up at. */
function playing(...ms: number[]) {
  const steps = ms.map(took)
  const started = Date.now()
  const shown: number[] = []
  let at = 0
  const player = new StoryPlayer(host, () => {
    const next = steps[++at]
    if (next) {
      shown.push(Date.now() - started)
    }
    return next
  })
  return { player, shown, start: () => player.play(steps[0]) }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('StoryPlayer', () => {
  it('shows each step for as long as it took, within what can be watched', () => {
    const { shown, start } = playing(1000, 5, 60_000, 1000)
    start()
    vi.runAllTimers()
    expect(shown).toEqual([1000, 1420, 3020])
  })

  it('stops by itself after the last step', () => {
    const { player, start } = playing(1000, 1000)
    start()
    expect(player.playing).toBe(true)
    vi.runAllTimers()
    expect(player.playing).toBe(false)
  })

  it('goes faster and slower within its speeds', () => {
    const { player, shown, start } = playing(1000, 1000)
    player.changeSpeed(1)
    start()
    vi.runAllTimers()
    expect(shown).toEqual([500])

    SPEEDS.forEach(() => player.changeSpeed(1))
    expect(player.speed).toBe(SPEEDS[SPEEDS.length - 1])
    player.changeSpeed(-SPEEDS.length)
    expect(player.speed).toBe(SPEEDS[0])
  })

  it('shows nothing more once it is stopped', () => {
    const { player, shown, start } = playing(1000, 1000)
    start()
    player.stop()
    vi.runAllTimers()
    expect(shown).toEqual([])
  })
})
