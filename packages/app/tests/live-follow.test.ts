import { describe, expect, it } from 'vitest'

import { LiveFollow } from '../src/components/browser/live-follow.js'

const frame = {}

/** A follower that has watched a live run start: it saw the list empty, then its first mutation. */
function watching(list: unknown[]): LiveFollow {
  const follow = new LiveFollow()
  follow.observe([], true)
  follow.observe(list, true)
  return follow
}

describe('LiveFollow', () => {
  it('rebuilds at the newest mutation of a live run, then applies only what arrived since', () => {
    const list = ['doc', 'a']
    const follow = watching(list)
    expect(follow.next(list, frame)).toEqual({ rebuild: true, from: 0, to: 1 })
    expect(follow.next(list, frame)).toBeUndefined()
    const grown = [...list, 'b', 'c']
    follow.observe(grown, true)
    expect(follow.next(grown, frame)).toEqual({
      rebuild: false,
      from: 2,
      to: 3
    })
  })

  it('leaves a list it first saw whole at its first capture', () => {
    const follow = new LiveFollow()
    follow.observe(['doc', 'a'], true)
    expect(follow.following).toBe(false)
    expect(follow.next(['doc', 'a'], frame)).toBeUndefined()
  })

  it('never follows a trace in the player', () => {
    const follow = new LiveFollow()
    follow.observe([], false)
    follow.observe(['doc'], false)
    expect(follow.following).toBe(false)
  })

  it('waits for a document to render into', () => {
    const follow = watching(['doc'])
    expect(follow.next(['doc'], undefined)).toBeUndefined()
    expect(follow.next(['doc'], frame)).toEqual({
      rebuild: true,
      from: 0,
      to: 0
    })
  })

  it('rebuilds into a new document, such as one the view swapped back in', () => {
    const follow = watching(['doc'])
    follow.next(['doc'], frame)
    expect(follow.next(['doc', 'a'], {})).toEqual({
      rebuild: true,
      from: 1,
      to: 1
    })
  })

  it('keeps a selection made before the run captured anything, until the next run', () => {
    const follow = new LiveFollow()
    const empty: unknown[] = []
    follow.observe(empty, true)
    follow.stop()
    follow.observe(empty, true)
    const doc = { run: 1 }
    follow.observe([doc], true)
    expect(follow.following).toBe(false)
    expect(follow.next([doc, 'a'], frame)).toBeUndefined()
    follow.observe([], true)
    follow.observe([{ run: 2 }], true)
    expect(follow.following).toBe(true)
  })

  it('unpins at the next run even when the pinned run captured nothing', () => {
    const follow = new LiveFollow()
    const firstRun: unknown[] = []
    follow.observe(firstRun, true)
    follow.stop()
    follow.observe(firstRun, true)
    // The next run starts with a new empty list.
    follow.observe([], true)
    follow.observe([{ run: 2 }], true)
    expect(follow.following).toBe(true)
  })

  it('follows the list shown after a reset, even when a selection had pinned the last one', () => {
    const follow = watching(['doc'])
    follow.stop()
    follow.reset()
    const shown = [{ run: 'b' }]
    follow.observe(shown, true)
    expect(follow.following).toBe(true)
    expect(follow.next(shown, frame)).toEqual({
      rebuild: true,
      from: 0,
      to: 0
    })
  })

  it('does not follow after a reset when the trace is not live', () => {
    const follow = watching(['doc'])
    follow.reset()
    follow.observe(['doc', 'a'], false)
    expect(follow.following).toBe(false)
  })

  it('stops once a row is selected, and follows again when the next run starts from empty', () => {
    const doc = { run: 1 }
    const follow = watching([doc])
    follow.next([doc], frame)
    follow.stop()
    expect(follow.next([doc, 'a'], frame)).toBeUndefined()
    follow.observe([], true)
    const next = [{ run: 2 }]
    follow.observe(next, true)
    expect(follow.following).toBe(true)
    expect(follow.next(next, frame)).toEqual({
      rebuild: true,
      from: 0,
      to: 0
    })
  })
})
