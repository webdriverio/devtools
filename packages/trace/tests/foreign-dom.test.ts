import { describe, expect, it } from 'vitest'

import { frameDocuments } from '../src/foreign-dom.js'
import type { DomNode } from '../src/trace-reader-types.js'

/** A resolved node as markup, so a test reads the document it expects. */
function markup(node: DomNode | undefined): string {
  if (node === undefined || typeof node === 'string') {
    return node ?? 'none'
  }
  const attributes = Object.entries(node.attributes)
    .map(([name, value]) => ` ${name}="${value}"`)
    .join('')
  return `<${node.tag}${attributes}>${node.children.map(markup).join('')}</${node.tag}>`
}

const FIRST = [
  'HTML',
  {},
  ['HEAD', {}, ['TITLE', {}, 'Shop']],
  ['BODY', { class: 'page' }, ['H1', {}, 'Cart'], ['P', {}, 'empty']]
]
// Post-order over FIRST: 0 'Shop', 1 TITLE, 2 HEAD, 3 'Cart', 4 H1, 5 'empty', 6 P, 7 BODY, 8 HTML.

describe('frameDocuments', () => {
  it('reads a snapshot written out in full, lowercasing tags and keeping string attributes', () => {
    const doc = frameDocuments([
      ['HTML', { lang: 'en', n: 1 }, ['BODY']]
    ]).documentAt
    expect(markup(doc(0)?.root)).toBe('<html lang="en"><body></body></html>')
  })

  it('resolves a reference to a node of an earlier snapshot, numbered in post-order over its text and elements', () => {
    const doc = frameDocuments([
      FIRST,
      ['HTML', {}, [[1, 2]], ['BODY', {}, [[1, 4]], ['P', {}, 'two items']]]
    ]).documentAt
    expect(markup(doc(1)?.root)).toBe(
      '<html><head><title>Shop</title></head><body><h1>Cart</h1><p>two items</p></body></html>'
    )
  })

  it('resolves a reference inside a referenced node against the snapshot that node came from', () => {
    const second = ['HTML', {}, [[1, 2]], ['BODY', {}, [[1, 4]], [[1, 6]]]]
    // Post-order over SECOND's own nodes: 0 BODY, 1 HTML; its references are not numbered.
    const third = ['HTML', {}, [[2, 2]], [[1, 0]]]
    const doc = frameDocuments([FIRST, second, third]).documentAt
    expect(markup(doc(2)?.root)).toBe(
      '<html><head><title>Shop</title></head><body><h1>Cart</h1><p>empty</p></body></html>'
    )
  })

  it('resolves a document that is one reference to an earlier one', () => {
    const doc = frameDocuments([FIRST, [[1, 8]]]).documentAt
    expect(markup(doc(1)?.root)).toBe(markup(doc(0)?.root))
  })

  it('drops a reference to no earlier snapshot or to no node, rather than looping or throwing', () => {
    const doc = frameDocuments([
      FIRST,
      ['HTML', {}, [[0, 0]], [[5, 0]], [[1, 99]], ['BODY']]
    ]).documentAt
    expect(markup(doc(1)?.root)).toBe('<html><body></body></html>')
    expect(doc(5)).toBeUndefined()
  })

  it('numbers a node below any depth, so a reference past a deep subtree finds its node', () => {
    let deep: unknown = 'leaf'
    for (let level = 0; level < 300; level++) {
      deep = ['DIV', {}, deep]
    }
    const doc = frameDocuments([
      ['HTML', {}, ['BODY', {}, deep]],
      ['HTML', {}, ['BODY', {}, [[1, 0]]]]
    ]).documentAt
    expect(markup(doc(1)?.root)).toBe('<html><body>leaf</body></html>')
  })

  it('says when a document was cut at the node limit', () => {
    const items = Array.from({ length: 30_000 }, () => ['LI', {}, 'item'])
    const doc = frameDocuments([
      ['HTML', {}, ['BODY', {}, ['UL', {}, ...items]]]
    ]).documentAt
    expect(doc(0)?.truncated).toBe(true)
    expect(frameDocuments([FIRST]).documentAt(0)?.truncated).toBe(false)
  })

  it('resolves an element of many children that are not nodes, referenced many times, in bounded time', () => {
    const junk = ['DIV', {}, ...new Array(100_000).fill(0)]
    const references = Array.from({ length: 1000 }, () => [[1, 0]])
    const doc = frameDocuments([
      ['HTML', {}, ['BODY', {}, junk]],
      ['HTML', {}, ['BODY', {}, ...references]]
    ]).documentAt
    const started = performance.now()
    const resolved = doc(1)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(resolved?.truncated).toBe(true)
  }, 60_000)
})
