import { REMOVED_EMPTY_TEXT, type TraceMutation } from '@wdio/devtools-shared'
import { describe, expect, it, vi } from 'vitest'

import { ReplayedPage } from '../src/replayed-page.js'

const node = (
  type: string,
  ref: string,
  attributes: Record<string, string> = {},
  ...children: unknown[]
) => ({
  type,
  props: {
    'data-wdio-ref': ref,
    ...attributes,
    ...(children.length
      ? { children: children.length === 1 ? children[0] : children }
      : {})
  }
})

const change = (mutation: Partial<TraceMutation>): TraceMutation => ({
  type: 'childList',
  addedNodes: [],
  removedNodes: [],
  timestamp: 1,
  ...mutation
})

/** A page with a heading, a field and a button. */
function opened(): ReplayedPage {
  const page = new ReplayedPage()
  const body = node(
    'body',
    '3',
    {},
    node('h2', '4', {}, 'Login'),
    node('input', '5', { id: 'user', type: 'text' }),
    node('button', '6', { id: 'go' }, 'Go')
  )
  const head = node('head', '1', {}, node('title', '2', {}, 'Shop'))
  page.apply(
    change({
      addedNodes: [node('html', '0', {}, head, body)],
      url: 'https://shop.test/login'
    })
  )
  return page
}

/** The page's lines below its header. */
const lines = (page: ReplayedPage) =>
  page
    .text()!
    .split('\n')
    .slice(1)
    .map((line) => line.trim().replace(/\s+→.*/, ''))

describe('ReplayedPage', () => {
  // Regression: a wrapping label's text was kept from the first reading.
  it("names a control from its label's present text", () => {
    const page = new ReplayedPage()
    const label = node(
      'label',
      '2',
      {},
      'Loading',
      node('input', '3', { type: 'text' })
    )
    page.apply(
      change({
        addedNodes: [node('html', '0', {}, node('body', '1', {}, label))]
      })
    )
    expect(page.text()).toContain('textbox "Loading"')

    page.apply(
      change({
        type: 'characterData',
        target: '2',
        newTextContent: 'Email',
        childIndex: 0
      } as Partial<TraceMutation>)
    )
    expect(page.text()).toContain('textbox "Email"')
  })

  it('counts the elements a text walks', () => {
    expect(new ReplayedPage().countElements()).toBe(0)
    expect(opened().countElements()).toBe(7)
  })

  it('has no text before the first document', () => {
    expect(new ReplayedPage().text()).toBeUndefined()
  })

  it('reads the document as its accessibility text, with locators', () => {
    const text = opened().text()!
    expect(text).toContain('[Page: Shop — https://shop.test/login]')
    expect(text).toMatch(/textbox .*→\s+#user/)
    expect(lines(opened())).toEqual([
      'heading[2] "Login"',
      'textbox ∈ "Login"',
      'button "Go" ∈ "Login"'
    ])
  })

  // Regression: the comment's empty text went in place of the text the page removed.
  it('replaces the text beside a comment', () => {
    const page = opened()
    const save = node('button', '9', { id: 'save' }, '', 'Save')
    page.apply(change({ target: '3', nextSibling: '4', addedNodes: [save] }))
    page.apply(
      change({
        target: '9',
        removedNodes: [null] as unknown as string[],
        addedNodes: ['Saved']
      })
    )
    expect(lines(page)[0]).toBe('button "Saved"')
  })

  // Regression: the text the page still shows went in place of the empty one it removed.
  it('keeps the text beside a removed empty one', () => {
    const page = opened()
    const save = node('button', '9', { id: 'save' }, '', 'Save')
    page.apply(change({ target: '3', nextSibling: '4', addedNodes: [save] }))
    page.apply(change({ target: '9', removedNodes: [REMOVED_EMPTY_TEXT] }))
    expect(lines(page)[0]).toBe('button "Save"')
  })

  it('adds nodes where they were added, and removes them by ref', () => {
    const page = opened()
    // The collector wraps an added element in a node without a type.
    const alert = {
      props: { children: node('button', '9', { id: 'x' }, 'Close') }
    }
    page.apply(change({ target: '3', nextSibling: '4', addedNodes: [alert] }))
    expect(lines(page)[0]).toBe('button "Close"')
    page.apply(change({ target: '3', removedNodes: ['9'] }))
    expect(lines(page)[0]).toBe('heading[2] "Login"')
  })

  // Regression: every list a page replaced stayed in memory until the replay ended.
  it('lets go of what was removed, and keeps what was put back', () => {
    const set = vi.spyOn(Map.prototype, 'set')
    const page = opened()
    const maps = set.mock.contexts as Map<string, unknown>[]
    const held = maps.find((map) => map.has('6'))!
    set.mockRestore()
    const before = held.size
    for (const ref of ['20', '30', '40']) {
      const list = node('ul', ref, {}, node('li', `${ref}1`, {}, 'Item'))
      page.apply(change({ target: '3', addedNodes: [list] }))
      page.apply(change({ target: '3', removedNodes: [ref] }))
    }
    expect(held.size).toBe(before)

    // Put back in one record: the new element answers to the ref.
    const moved = node('button', '6', { id: 'go' }, 'Go')
    page.apply(
      change({ target: '3', removedNodes: ['6'], addedNodes: [moved] })
    )
    page.apply(change({ target: '3', removedNodes: ['6'] }))
    expect(page.text()).not.toContain('button')
  })

  it('replaces a text whether the node or its data changed', () => {
    const page = opened()
    page.apply(
      change({
        type: 'characterData',
        target: '4',
        newTextContent: 'Sign in',
        childIndex: 0
      } as Partial<TraceMutation>)
    )
    expect(lines(page)[0]).toBe('heading[2] "Sign in"')
    page.apply(
      change({
        target: '4',
        removedNodes: [null as unknown as string],
        addedNodes: ['Welcome']
      })
    )
    expect(lines(page)[0]).toBe('heading[2] "Welcome"')
  })

  it('follows attributes set and removed', () => {
    const page = opened()
    const hidden = (attributeValue?: string) =>
      change({
        type: 'attributes',
        target: '6',
        attributeName: 'style',
        attributeValue
      })
    page.apply(hidden('display: none'))
    expect(page.text()).not.toContain('"Go"')
    page.apply(hidden())
    expect(page.text()).toContain('"Go"')
  })

  it('starts over at the next document, and ignores a change to a node it does not hold', () => {
    const page = opened()
    page.apply(
      change({
        addedNodes: [
          node(
            'html',
            '0',
            {},
            node('body', '1', {}, node('h1', '2', {}, 'Hi'))
          )
        ],
        url: 'https://shop.test/home'
      })
    )
    page.apply(change({ target: '6', addedNodes: ['late'] }))
    expect(lines(page)).toEqual(['heading[1] "Hi"'])
    expect(page.text()).toContain('https://shop.test/home')
  })
})
