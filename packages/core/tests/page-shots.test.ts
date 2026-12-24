import { describe, expect, it } from 'vitest'
import { keepsShot, PageShots } from '../src/page-shots.js'

/** Shots that end when told to, numbered in the order they began. */
function manual() {
  const ends: ((shot?: string) => void)[] = []
  const shots = new PageShots(
    () =>
      new Promise((resolve) => {
        const nth = ends.length + 1
        ends.push((shot = `shot ${nth}`) => resolve(shot))
      })
  )
  return { ends, shots }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
/** Longer than the pause a shot waits for. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 40))

describe('PageShots', () => {
  it('begins once the test pauses, one for the requests made until then', async () => {
    const { ends, shots } = manual()
    const rows = [shots.request(), shots.request()]
    await tick()
    expect(ends).toHaveLength(0)
    await pause()
    expect(ends).toHaveLength(1)
    rows.push(shots.request())
    ends[0]!()
    await pause()
    ends[1]!()
    expect(await Promise.all(rows)).toEqual(['shot 1', 'shot 1', 'shot 2'])
  })

  it('is settled once every requested shot is taken, without the pause', async () => {
    const { ends, shots } = manual()
    expect(shots.settled()).toBeUndefined()
    void shots.request(true)
    void shots.request()
    let settled = false
    void shots.settled()!.then(() => {
      settled = true
    })
    ends[0]!()
    await tick()
    expect(settled).toBe(false)
    ends[1]!()
    await tick()
    expect(settled).toBe(true)
    expect(shots.settled()).toBeUndefined()
  })

  it('carries on after a shot that fails', async () => {
    let fail = true
    const shots = new PageShots(async () => {
      if (fail) {
        throw new Error('an alert is open')
      }
      return 'shot'
    })
    expect(await shots.request()).toBeUndefined()
    fail = false
    expect(await shots.request()).toBe('shot')
  })

  it('never begins one the next change leaves no pause for', async () => {
    const { ends, shots } = manual()
    const row = shots.request()
    expect(shots.beforeChange()).toBeUndefined()
    expect(await row).toBeUndefined()
    await pause()
    expect(ends).toHaveLength(0)
  })

  it('drops one still running when the page changes, so nothing waits and no picture shows a later page', async () => {
    const { ends, shots } = manual()
    const running = shots.request()
    await pause()
    expect(shots.beforeChange()).toBeUndefined()
    const after = shots.request(true)
    ends[0]!()
    await tick()
    ends[1]!()
    expect(await Promise.all([running, after])).toEqual([undefined, 'shot 2'])
  })

  it('waits only for a shot asked to be kept, and drops the one after it', async () => {
    const { ends, shots } = manual()
    const page = shots.request(true)
    const read = shots.request()
    const change = shots.beforeChange()
    expect(change).toBeInstanceOf(Promise)
    ends[0]!()
    await change
    expect(await Promise.all([page, read])).toEqual(['shot 1', undefined])
    await pause()
    expect(ends).toHaveLength(1)
  })

  it('keeps a shared shot when any of its requests asked to', async () => {
    const { ends, shots } = manual()
    const read = shots.request()
    const slow = shots.request(true)
    const change = shots.beforeChange()
    ends[0]!()
    await change
    expect(await Promise.all([read, slow])).toEqual(['shot 1', 'shot 1'])
  })

  it.each([
    ['a page load', 'url', 40, true],
    ['a command that took long', 'click', 250, true],
    ['a quick click', 'click', 30, false]
  ])('keeps the shot of %s: %s', (_what, command, took, kept) => {
    expect(keepsShot(command, took)).toBe(kept)
  })
})
