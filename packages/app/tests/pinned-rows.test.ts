import { describe, it, expect } from 'vitest'

import {
  foldChain,
  pinnedChain,
  type PinCandidate
} from '../src/utils/pinned-rows.js'

const ROW = 30
const MAX = 3

/** A row laid out in the list: its own row at `row`, its box down to `end`, in list px. */
const node = (name: string, depth: number, row: number, end: number) => ({
  name,
  depth,
  row,
  end
})

// file › feature › two scenarios, the first with two steps that list actions.
const TREE = [
  node('file', 0, 0, 1000),
  node('feature', 1, 30, 1000),
  node('scenario A', 2, 60, 500),
  node('step 1', 3, 90, 300),
  node('step 2', 3, 300, 500),
  node('scenario B', 2, 500, 1000)
]

/** The tree as the viewport sees it once the list scrolled by `scrollTop`. */
const at = (scrollTop: number): (PinCandidate & { name: string })[] =>
  TREE.map((n) => ({
    name: n.name,
    depth: n.depth,
    top: n.row - scrollTop,
    bottom: n.end - scrollTop,
    rowTop: n.row - scrollTop
  }))

const names = (chain: { name: string }[]) => chain.map((c) => c.name)

describe('pinnedChain', () => {
  it('pins nothing while every row sits where it is', () => {
    expect(pinnedChain(at(0), 0, ROW, MAX)).toEqual([])
  })

  it('pins every row that holds what is in view, outermost first', () => {
    expect(names(pinnedChain(at(200), 0, ROW, MAX))).toEqual([
      'file',
      'feature',
      'scenario A',
      'step 1'
    ])
  })

  it('hands the slot to the next step once the first scrolls under the pinned rows', () => {
    expect(names(pinnedChain(at(400), 0, ROW, MAX))).toEqual([
      'file',
      'feature',
      'scenario A',
      'step 2'
    ])
  })

  it('hands over to the next scenario as soon as its row reaches the pinned rows', () => {
    expect(names(pinnedChain(at(450), 0, ROW, MAX))).toEqual([
      'file',
      'feature',
      'scenario B'
    ])
  })

  it('measures from a list top below something else pinned', () => {
    const offset = 44
    expect(names(pinnedChain(at(200 - offset), offset, ROW, MAX))).toEqual([
      'file',
      'feature',
      'scenario A',
      'step 1'
    ])
  })

  it('ignores a folded row, which takes up no room', () => {
    const folded = at(200).map((c) =>
      c.name === 'step 1' ? { ...c, top: 0, bottom: 0, rowTop: 0 } : c
    )
    expect(names(pinnedChain(folded, 0, ROW, MAX))).toEqual([
      'file',
      'feature',
      'scenario A'
    ])
  })
})

describe('foldChain', () => {
  it('folds the outer rows of a chain longer than the slots into the first one', () => {
    expect(foldChain(['file', 'feature', 'scenario', 'step'], 3)).toEqual({
      folded: ['file', 'feature'],
      rest: ['scenario', 'step']
    })
  })

  it('folds nothing that fits', () => {
    expect(foldChain(['feature', 'scenario', 'step'], 3)).toEqual({
      folded: [],
      rest: ['feature', 'scenario', 'step']
    })
  })
})
