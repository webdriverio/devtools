import { describe, expect, it } from 'vitest'

import { renamedIn, testFilesOf } from '../../src/baseline/saved-names.js'
import type { TimeWindowNode } from '../../src/baseline/types.js'

const nodes = (...entries: Partial<TimeWindowNode>[]) =>
  new Map(
    entries.map((entry, i) => {
      const uid = entry.uid ?? `u${i}`
      return [uid, { uid, kind: 'test' as const, childUids: [], ...entry }]
    })
  )

describe('testFilesOf', () => {
  it('names each file once, and none for a node without one', () => {
    expect(
      testFilesOf(nodes({ file: 'a.py' }, { file: 'a.py' }, {}, { file: 'b' }))
    ).toEqual(['a.py', 'b'])
  })
})

describe('renamedIn', () => {
  it('finds a title the save extended, and leaves the ones it kept', () => {
    const run = nodes({ title: 'signs in' }, { title: 'signs out' })
    expect(
      renamedIn(
        run,
        'it("signs in", a); it("signs out", b)',
        "it('signs in twice', a); it('signs out', b)"
      )
    ).toEqual(['u0'])
  })

  it('finds a renamed function or class, whatever its parameters', () => {
    const run = nodes(
      { title: 'test_login[chrome]' },
      { title: 'TestCart' },
      { title: 'test_total' }
    )
    expect(
      renamedIn(
        run,
        'class TestCart:\n  def test_login(a):\n  def test_total(b):',
        'class TestBasket:\n  def test_sign_in(a):\n  def test_total(b):'
      )
    ).toEqual(['u0', 'u1'])
  })

  it('says nothing of a title the file never spelled out, or without both texts', () => {
    const run = nodes({ title: 'logs in as tom' })
    expect(renamedIn(run, 'it(`logs in as ${user}`)', '')).toEqual([])
    expect(renamedIn(run, undefined, '')).toEqual([])
  })
})
