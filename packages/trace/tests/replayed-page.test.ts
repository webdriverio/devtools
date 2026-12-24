import type { TraceMutation } from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'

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
