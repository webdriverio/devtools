import { noteWorker } from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'

import { LiveFollow, QUIET_MS } from '../src/components/browser/live-follow.js'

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

  it('keeps following when a rerun takes its old rows out of the list, and rebuilds there', () => {
    const [old, a, b, c] = [{}, {}, {}, {}]
    const follow = watching([old, a, b])
    follow.next([old, a, b], frame)
    const left = [a, b, c]
    follow.observe(left, true)
    expect(follow.next(left, frame)).toMatchObject({ rebuild: true, to: 2 })
  })

  it('follows from here when told to, and until a selection', () => {
    const list = ['doc', 'a']
    const follow = new LiveFollow()
    follow.observe(list, true)
    follow.stop()
    follow.start()
    expect(follow.next(list, frame)).toEqual({ rebuild: true, from: 0, to: 1 })
    follow.stop()
    expect(follow.following).toBe(false)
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

  it("follows one parallel worker's page until it goes quiet, then rebuilds the other's", () => {
    const at = (timestamp: number, worker: number) => {
      const mutation = { timestamp }
      noteWorker([mutation], worker)
      return mutation
    }
    const [a, b, c] = [at(1, 1), at(2, 2), at(3, 1)]
    const follow = watching([a])
    expect(follow.page([a], 0)).toEqual({ own: [a], waiting: false })
    follow.next([a], frame)
    expect(follow.page([a, b], 1)).toEqual({ own: [a], waiting: true })
    expect(follow.page([a, b, c], 2)).toEqual({ own: [a, c], waiting: false })
    expect(follow.next([a, c], frame)).toMatchObject({ rebuild: false })
    // Regression: a page that then stood still was never moved to, as only a later change of its own counted.
    const d = at(4, 2)
    expect(follow.page([a, b, c, d], 3)).toMatchObject({ waiting: true })
    expect(follow.page([a, b, c, d], 3 + QUIET_MS)).toMatchObject({
      waiting: true
    })
    expect(follow.page([a, b, c, d], 4 + QUIET_MS)).toEqual({
      own: [b, d],
      waiting: false
    })
    expect(follow.next([b, d], frame)).toMatchObject({ rebuild: true, to: 1 })
  })

  // Regression: the bar over the page named one worker's test over another one's page.
  it("follows the watched worker's page, however much the others change", () => {
    const at = (timestamp: number, worker: number) => {
      const mutation = { timestamp }
      noteWorker([mutation], worker)
      return mutation
    }
    const [a, b, c] = [at(1, 1), at(2, 2), at(3, 2)]
    const follow = watching([a])
    expect(follow.page([a, b, c], 0, 1)).toEqual({ own: [a], waiting: false })
    follow.next([a], frame)
    expect(follow.page([a, b, c], 1, 2)).toEqual({
      own: [b, c],
      waiting: false
    })
    expect(follow.next([b, c], frame)).toMatchObject({ rebuild: true, to: 1 })
  })

  // Regression: until the watched worker's page was recorded, another worker's was shown under its test's name.
  it('shows no other page while the watched worker has recorded none', () => {
    const a = { timestamp: 1 }
    noteWorker([a], 1)
    const follow = watching([a])
    follow.page([a], 0, 1)
    follow.next([a], frame)
    expect(follow.page([a], 1, 2)).toEqual({ own: [], waiting: false })
    expect(follow.next([], frame)).toBeUndefined()
    const b = { timestamp: 2 }
    noteWorker([b], 2)
    expect(follow.page([a, b], 2, 2)).toEqual({ own: [b], waiting: false })
    expect(follow.next([b], frame)).toMatchObject({ rebuild: true })
  })
})
