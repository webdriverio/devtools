/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from 'vitest'

import { archivedResources } from '../src/components/browser/archived-resources.js'
import {
  documentRootIndex,
  isDocumentRoot,
  MutationReplay,
  replayMutations
} from '../src/components/browser/mutation-replay.js'

const record = (over: Partial<TraceMutation>): TraceMutation => ({
  type: 'childList',
  addedNodes: [],
  removedNodes: [],
  timestamp: 0,
  ...over
})

const anchor = (url?: string) =>
  record({ addedNodes: [{ type: 'html', props: {} }], url })
const text = (target: string) => record({ target, addedNodes: ['hi'] })
const attribute = (target: string) =>
  record({ type: 'attributes', target, attributeName: 'disabled' })

describe('isDocumentRoot', () => {
  it('is the anchor the collector emits, with or without its page URL', () => {
    expect(isDocumentRoot(anchor('http://page/'))).toBe(true)
    expect(isDocumentRoot(anchor())).toBe(true)
  })

  it('is not a change to an element, nor a childList of several nodes', () => {
    expect(isDocumentRoot(text('7'))).toBe(false)
    expect(isDocumentRoot(attribute('8'))).toBe(false)
    expect(isDocumentRoot(record({ addedNodes: ['a', 'b'] }))).toBe(false)
  })
})

describe('documentRootIndex', () => {
  const list = [anchor('http://a/'), attribute('8'), anchor(), text('7')]

  it('is the last anchor at or before the index, a url-less one included', () => {
    expect(documentRootIndex(list, 3)).toBe(2)
    expect(documentRootIndex(list, 1)).toBe(0)
  })

  it('is 0 when no anchor comes before the index', () => {
    expect(documentRootIndex([attribute('8'), text('7')], 1)).toBe(0)
    expect(documentRootIndex(list, -1)).toBe(0)
  })
})

describe('replayMutations', () => {
  it('applies the range in order, goes on past a failure, and gives the last anchor URL', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const list = [
      anchor('http://a/'),
      text('7'),
      anchor('http://b/'),
      text('9')
    ]
    const applied: TraceMutation[] = []
    const failure = new Error('no element')

    const url = await replayMutations(list, 1, 3, async (mutation) => {
      applied.push(mutation)
      if (mutation === list[2]) {
        throw failure
      }
    })

    expect(applied).toEqual([list[1], list[2], list[3]])
    expect(url).toBe('http://b/')
    expect(warn).toHaveBeenCalledWith('Failed to render mutation', failure)
    warn.mockRestore()
  })

  it('gives no URL when the range holds no anchor that carries one', async () => {
    expect(
      await replayMutations([text('7'), anchor()], 0, 1, async () => {})
    ).toBeUndefined()
  })
})

describe('MutationReplay', () => {
  it('points CSS a page adds to a style it already has at the copies, and no other text', async () => {
    archivedResources.passThrough('http://localhost:3000')
    const page = document.implementation.createHTMLDocument('replay')
    page.head.innerHTML =
      '<base href="https://site.test/"><style data-wdio-ref="1"></style>'
    page.body.innerHTML = '<p data-wdio-ref="2"></p>'
    const replay = new MutationReplay({
      document: () => page,
      pageUrl: () => 'https://site.test/',
      rendered: () => {}
    })
    const css = '@font-face{src:url(/i.woff2)}'

    await replay.apply(record({ target: '1', addedNodes: [css] }))
    await replay.apply(record({ target: '2', addedNodes: [css] }))
    archivedResources.load([])

    expect(page.querySelector('style')?.textContent).toContain(
      'url("http://localhost:3000/api/page-resource?url='
    )
    expect(page.querySelector('p')?.textContent).toBe(css)
  })

  // Regression: the comment's empty text went in place of the text the page removed.
  it('replaces the text beside a comment', async () => {
    const page = document.implementation.createHTMLDocument('replay')
    page.body.innerHTML = '<button data-wdio-ref="1"></button>'
    const button = page.querySelector('button')!
    button.append('', 'Save')
    const replay = new MutationReplay({
      document: () => page,
      pageUrl: () => 'https://site.test/',
      rendered: () => {}
    })
    const removedNodes = [null] as unknown as string[]

    await replay.apply(
      record({ target: '1', removedNodes, addedNodes: ['Saved'] })
    )

    expect(button.textContent).toBe('Saved')
  })
})
