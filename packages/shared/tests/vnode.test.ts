import { describe, expect, it } from 'vitest'
import { asVNode, childrenOf } from '../src/vnode.js'

describe('asVNode', () => {
  it('reads an object as a node and nothing else', () => {
    const node = { type: 'div', props: {} }
    expect(asVNode(node)).toBe(node)
    expect(asVNode('text')).toBeUndefined()
    expect(asVNode(null)).toBeUndefined()
    expect(asVNode([node])).toBeUndefined()
  })
})

describe('childrenOf', () => {
  it('lists none, one or many children', () => {
    expect(childrenOf({ type: 'br' })).toEqual([])
    expect(childrenOf({ props: { children: null } })).toEqual([])
    expect(childrenOf({ props: { children: 'hi' } })).toEqual(['hi'])
    expect(childrenOf({ props: { children: ['a', 'b'] } })).toEqual(['a', 'b'])
  })
})
