import { describe, expect, it } from 'vitest'

import { indexDom } from '../src/dom-index.js'
import { matchDom } from '../src/dom-match.js'
import type { DomElement, DomNode } from '../src/trace-reader-types.js'

const el = (
  tag: string,
  attributes: Record<string, string> = {},
  ...children: DomNode[]
): DomElement => ({ tag, attributes, children })

const PAGE = indexDom(
  el(
    'html',
    {},
    el('head', {}, el('title', {}, 'Shop')),
    el(
      'body',
      {},
      el('label', { for: 'user' }, 'User name'),
      el('input', { id: 'user', type: 'text', required: '' }),
      el('input', { id: 'agree', type: 'checkbox', checked: 'true' }),
      el(
        'ul',
        { class: 'menu main' },
        el('li', {}, el('a', { href: '/one' }, ' Order  one ')),
        el('li', { class: 'on' }, el('a', { href: '/two' }, 'Order two'))
      ),
      el(
        'svg',
        { viewBox: '0 0 8 8' },
        el('title', {}, 'Cart'),
        el('path', { id: 'cart' }),
        el('foreignObject', {}, el('p', { id: 'inside' }, 'note'))
      ),
      el('button', { id: 'go', '@click': 'go()' }, 'Go ', el('b', {}, 'now'))
    )
  )
)

/** Each match by its id, else its text, else its tag. */
const found = (selector: string, runner?: 'mocha' | 'selenium-webdriver') => {
  const match = matchDom(PAGE, selector, runner)
  return 'problem' in match
    ? match.problem
    : match.elements.map(
        (element) =>
          element.attributes.id ?? (PAGE.textOf(element).trim() || element.tag)
      )
}

describe('matchDom', () => {
  it.each([
    ['#go', ['go']],
    ['INPUT', ['user', 'agree']],
    ['.menu a', ['Order  one', 'Order two']],
    ['a, #user', ['user', 'Order  one', 'Order two']],
    ['li:nth-child(2) > a[href^="/t"]', ['Order two']],
    ['li:has(> a[href="/two"]) a', ['Order two']],
    ['label + input:required', ['user']],
    ['li:not(.on):first-of-type a', ['Order  one']],
    ['input:checked', ['agree']],
    ['svg[viewBox="0 0 8 8"] path', ['cart']],
    ['#\\67 o', ['go']],
    ['a[href="/two" i]', ['Order two']],
    ['input[type=text]', ['user']],
    ['input[ type = "text" ]', ['user']],
    ['input[type= text]', ['user']],
    ['a.on:enabled, ul:enabled', []],
    ['li:nth-child( 2n + 1 ) a', ['Order  one']],
    ['button[\\@click="go()"]', ['go']],
    ['html:root > body > button', ['go']],
    [':root > head', ['Shop']],
    ['.missing', []]
  ])('finds what the CSS selector %s does in a browser', (selector, ids) => {
    expect(found(selector)).toEqual(ids)
  })

  it.each([
    ['//BUTTON[@ID="go"]', ['go']],
    ['//li[last()]/a', ['Order two']],
    ['//*[normalize-space(.)="Go now"]', ['go']],
    ['//a[contains(., "two")]/preceding::input', ['user', 'agree']],
    ['//*[@id=id("user")/@id] | //li[1]/a', ['user', 'Order  one']],
    ['//li | //li[1]', ['Order  one', 'Order two']],
    // A browser keeps an svg's elements out of reach of a plain name, but not what a foreignObject holds.
    ['//svg', []],
    ['//title', ['Shop']],
    ['//p', ['inside']],
    ['//*[name()="path"]', ['cart']],
    ['//absent/@href', []]
  ])('finds what the XPath %s does in a browser', (selector, ids) => {
    expect(found(selector)).toEqual(ids)
  })

  it.each([
    ['=Order two', ['Order two']],
    ['*=Order', ['Order  one', 'Order two']],
    ['button=Go now', ['go']],
    ['aria/User name', ['user']]
  ])("finds what WebdriverIO's %s does", (selector, ids) => {
    expect(found(selector, 'mocha')).toEqual(ids)
  })

  it.each([
    ['button:contains("Go")', ':contains cannot be tried on a recorded page'],
    [
      'li:not(:contains("one"))',
      ':contains cannot be tried on a recorded page'
    ],
    ['a:hover', ':hover cannot be tried on a recorded page'],
    ['[type!="text"]', '[type!=…] is not CSS: use :not([type="…"])'],
    ['//a/@href', 'This XPath selects text or attributes, not elements'],
    ['a::before', '::before is not an element of the page'],
    ['li:nth-child(', 'Not a valid CSS selector'],
    ['//li[', 'Not a valid XPath'],
    ['#1st', 'Not a valid CSS selector'],
    ['li.2', 'Not a valid CSS selector'],
    ['[data-id= 5]', 'Not a valid CSS selector'],
    ['[data-id=5]', 'Not a valid CSS selector'],
    ['a[href=/two]', 'Not a valid CSS selector'],
    ['', 'Not a valid CSS selector'],
    ['> a', 'Not a valid CSS selector'],
    ['li >', 'Not a valid CSS selector'],
    ['$go', 'Not a valid CSS selector'],
    ['>>>#go', 'A replayed page holds no shadow roots']
  ])('refuses %s, saying why', (selector, problem) => {
    expect(found(selector)).toBe(problem)
  })

  it("means what a browser does by a form's states", () => {
    const index = indexDom(
      el(
        'html',
        {},
        el('head', {}, el('link', { href: '/a.css' })),
        el(
          'body',
          {},
          el(
            'fieldset',
            { id: 'off', disabled: '' },
            el('legend', {}, el('input', { id: 'kept' })),
            el('input', { id: 'inner' })
          ),
          el('input', { id: 'free' }),
          // The collector records a new choice on the select, and leaves the options as they were.
          el(
            'select',
            { id: 'size', value: 'l' },
            el('option', { id: 's', selected: '' }, 'Small'),
            el('option', { id: 'l', value: 'l' }, 'Large')
          ),
          el(
            'select',
            { id: 'tone' },
            el('option', { id: 'red', selected: '' }, 'Red')
          ),
          el('a', { id: 'home', href: '/' }, 'Home')
        )
      )
    )
    const ids = (selector: string) => {
      const match = matchDom(index, selector)
      return 'elements' in match
        ? match.elements.map(({ attributes }) => attributes.id)
        : match.problem
    }
    expect(ids(':disabled')).toEqual(['off', 'inner'])
    expect(ids('input:enabled')).toEqual(['kept', 'free'])
    expect(ids('option:checked')).toEqual(['l', 'red'])
    expect(ids(':link')).toEqual(['home'])
    expect(ids(':any-link')).toEqual(['home'])
  })

  it.each([
    [
      'several can be selected',
      { multiple: '', value: 'a' },
      [el('option', { value: 'a' }), el('option', { value: 'b' })]
    ],
    [
      'two have the selected value',
      { value: 'a' },
      [el('option', { value: 'a' }), el('option', { value: 'a' })]
    ]
  ])('refuses :checked for a list where %s', (_, attributes, options) => {
    const index = indexDom(
      el('html', {}, el('body', {}, el('select', attributes, ...options)))
    )
    expect(matchDom(index, 'option:checked')).toEqual({
      problem: expect.stringContaining('does not say which options')
    })
    expect(matchDom(index, 'option')).toMatchObject({ elements: options })
  })

  // Regression: each option searched the whole list again.
  it('reads the options of a long list once for :checked', () => {
    let reads = 0
    const options = Array.from({ length: 500 }, (_, at) =>
      el('option', {
        get value() {
          reads++
          return `v${at}`
        }
      })
    )
    const index = indexDom(
      el('html', {}, el('body', {}, el('select', { value: 'v7' }, ...options)))
    )
    reads = 0
    expect(matchDom(index, 'option:checked')).toEqual({
      elements: [options[7]]
    })
    expect(reads).toBeLessThan(5 * options.length)
  })

  it('keeps a formula out of reach of a plain name in XPath, but not the HTML in it', () => {
    const index = indexDom(
      el(
        'html',
        {},
        el(
          'body',
          {},
          el(
            'math',
            {},
            el('mi', {}, 'x'),
            el('mtext', {}, el('b', {}, 'note')),
            el(
              'annotation-xml',
              { encoding: 'text/html' },
              el('i', {}, 'html')
            ),
            el('annotation-xml', {}, el('u', {}, 'xml'))
          )
        )
      )
    )
    const count = (selector: string) => {
      const match = matchDom(index, selector)
      return 'elements' in match ? match.elements.length : match.problem
    }
    expect(['//math', '//mi', '//b', '//i', '//u'].map(count)).toEqual([
      0, 0, 1, 1, 0
    ])
    expect(count('//*[local-name()="mi"]')).toBe(1)
    expect(count('mi')).toBe(1)
  })

  it('reads a WebdriverIO form as CSS for a runner that has none', () => {
    expect(found('=Order two', 'selenium-webdriver')).toBe(
      'Not a valid CSS selector'
    )
  })

  // Regression: comparing positions by walking siblings took 18 s for this.
  it('answers an XPath over 10,000 siblings at once', () => {
    const rows = Array.from({ length: 10_000 }, (_, at) =>
      el('div', { id: `d${at}` }, `row ${at}`)
    )
    const index = indexDom(el('html', {}, el('body', {}, ...rows)))
    const from = performance.now()
    expect(matchDom(index, '//div')).toMatchObject({
      elements: { length: 10_000 }
    })
    expect(performance.now() - from).toBeLessThan(3_000)
  })
})
