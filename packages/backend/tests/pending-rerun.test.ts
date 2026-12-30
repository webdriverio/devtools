import { describe, expect, it } from 'vitest'

import { PendingRerun } from '../src/baseline/pending-rerun.js'
import type { TimeWindowNode } from '../src/baseline/types.js'

const test = (uid: string, start?: number, end?: number): TimeWindowNode => ({
  uid,
  kind: 'test',
  start,
  end,
  childUids: []
})
const suite = (uid: string, childUids: string[]): TimeWindowNode => ({
  uid,
  kind: 'suite',
  childUids
})
const nodesOf = (...nodes: TimeWindowNode[]) =>
  new Map(nodes.map((node) => [node.uid, node]))

describe('PendingRerun', () => {
  const nodes = nodesOf(
    suite('spec', ['nested', 'a']),
    suite('nested', ['b']),
    test('a', 0, 100),
    test('b', 100, 200),
    test('c', 200, 300)
  )

  it('waits for the test launched, and no other', () => {
    const pending = new PendingRerun()
    expect(pending.waits(nodes.get('a'))).toBe(false)
    pending.start('a', nodes)
    expect(pending.waits(nodes.get('a'))).toBe(true)
    expect(pending.waits(nodes.get('b'))).toBe(false)
  })

  it("waits for every test in a suite, and for all of them on Run All's uid", () => {
    const waiting = (uid: string) => {
      const pending = new PendingRerun()
      pending.start(uid, nodes)
      return ['a', 'b', 'c'].filter((each) => pending.waits(nodes.get(each)))
    }
    expect(waiting('spec')).toEqual(['a', 'b'])
    expect(waiting('*')).toEqual(['a', 'b', 'c'])
  })

  it('stops waiting for a test once its new attempt starts', () => {
    const pending = new PendingRerun()
    pending.start('a', nodes)
    expect(pending.waits(test('a', 500))).toBe(false)
  })

  it('leaves a test alone that had not finished when the rerun was launched', () => {
    const pending = new PendingRerun()
    pending.start('a', nodesOf(test('a', 0)))
    expect(pending.waits(test('a', 0))).toBe(false)
  })

  it('ends with its own rerun, not with one launched before it', () => {
    const pending = new PendingRerun()
    pending.start('a', nodes)
    const first = pending.current
    pending.start('b', nodes)
    pending.end(first)
    expect(pending.waits(nodes.get('b'))).toBe(true)
    pending.end()
    expect(pending.waits(nodes.get('b'))).toBe(false)
  })
})
