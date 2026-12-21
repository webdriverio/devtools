import { describe, expect, it } from 'vitest'
import { alignByKey, MAX_ALIGN_CELLS } from '../src/key-alignment.js'

const align = (a: string[], b: string[]) => alignByKey(a, b, (item) => item)

const run = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${i}`)

describe('alignByKey', () => {
  it('pairs every item of two equal sequences', () => {
    expect(align(['a', 'b'], ['a', 'b'])).toMatchObject({
      pairs: [
        ['a', 'a'],
        ['b', 'b']
      ],
      hunks: []
    })
  })

  it('keeps one extra item as one hunk and pairs every item after it', () => {
    expect(align(['a', 'x', 'b', 'c'], ['a', 'b', 'c'])).toMatchObject({
      pairs: [
        ['a', 'a'],
        ['b', 'b'],
        ['c', 'c']
      ],
      hunks: [{ after: 'a', a: ['x'], b: [] }]
    })
  })

  it('names no item before a hunk at the start, and holds both sides of a replaced item', () => {
    expect(align(['x', 'a'], ['y', 'a'])).toMatchObject({
      pairs: [['a', 'a']],
      hunks: [{ a: ['x'], b: ['y'] }]
    })
  })

  it('pairs by key, keeping each side its own item', () => {
    const a = [{ key: 'k', side: 'a' }]
    const b = [{ key: 'k', side: 'b' }]
    expect(alignByKey(a, b, (item) => item.key).pairs).toEqual([[a[0], b[0]]])
  })

  it('lists the pairs and hunks in the sequences order', () => {
    expect(align(['x', 'a', 'y', 'b'], ['a', 'b', 'z']).steps).toEqual([
      { hunk: { a: ['x'], b: [] } },
      { pair: ['a', 'a'] },
      { hunk: { after: 'a', a: ['y'], b: [] } },
      { pair: ['b', 'b'] },
      { hunk: { after: 'b', a: [], b: ['z'] } }
    ])
  })

  it('groups a repeated key as a plain longest common subsequence does', () => {
    expect(align(['x', 'e'], ['e', 'e']).steps).toEqual([
      { hunk: { a: ['x'], b: [] } },
      { pair: ['e', 'e'] },
      { hunk: { after: 'e', a: [], b: ['e'] } }
    ])
  })

  it('lines two identical 20k-item sequences up without a table', () => {
    const items = run('k', 20_000)
    const started = performance.now()
    const { pairs, hunks, capped } = align(items, [...items])
    expect(performance.now() - started).toBeLessThan(2000)
    expect(pairs).toHaveLength(20_000)
    expect(hunks).toEqual([])
    expect(capped).toBeUndefined()
  })

  it('aligns a differing middle of up to MAX_ALIGN_CELLS cells, and holds a larger one as one uncounted hunk', () => {
    const side = Math.sqrt(MAX_ALIGN_CELLS) - 1
    const a = ['s', 'm', ...run('a', side - 1), 'e']
    const b = ['s', ...run('b', side - 1), 'm', 'e']
    const within = align(a, b)
    expect(within.capped).toBeUndefined()
    expect(within.pairs.map(([x]) => x)).toEqual(['s', 'm', 'e'])

    const over = align([...a.slice(0, -1), 'extra', 'e'], b)
    expect(over.capped).toBe(true)
    expect(over.pairs.map(([x]) => x)).toEqual(['s', 'e'])
    expect(over.hunks).toEqual([
      {
        after: 's',
        a: ['m', ...run('a', side - 1), 'extra'],
        b: [...run('b', side - 1), 'm']
      }
    ])
  })
})
