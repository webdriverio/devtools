// Pages the reader's port of the accessibility walk is tested on, and checked against the page script with.

import type { DomElement, DomNode } from '../../src/trace-reader-types.js'

export function el(
  tag: string,
  attributes: Record<string, string> = {},
  ...children: DomNode[]
): DomElement {
  return { tag, attributes, children }
}

export function page(...body: DomNode[]): DomElement {
  return el(
    'html',
    {},
    el('head', {}, el('title', {}, 'The Internet')),
    el('body', {}, ...body)
  )
}

export const DOM_PAGES = {
  checkboxes: page(
    el(
      'div',
      { id: 'content', class: 'large-12 columns', role: 'main' },
      el('h3', {}, 'Checkboxes'),
      el(
        'form',
        { id: 'checkboxes' },
        el('input', { type: 'checkbox' }),
        ' checkbox 1',
        el('br'),
        el('input', { type: 'checkbox', checked: '' }),
        ' checkbox 2'
      )
    ),
    el('script', {}, 'track()')
  ),
  names: page(
    el('span', { id: 'hint' }, 'Hint text'),
    el('button', { 'aria-label': 'Close' }),
    el('input', { 'aria-labelledby': 'hint', name: 'a' }),
    el('label', { for: 'email' }, 'Email'),
    el('input', { id: 'email', type: 'email' }),
    el('label', {}, 'Remember me', el('input', { type: 'radio' })),
    el('input', { type: 'image', alt: 'Go', 'data-testid': 'go' }),
    el('textarea', { placeholder: 'Notes' }),
    el('select', { title: 'Size', class: 'picker wide' })
  ),
  blankNames: page(
    el('label', { for: 'q' }),
    el('input', { id: 'q', placeholder: 'Search', title: 'Query' }),
    el('input', { name: 'r', placeholder: '  ', title: 'Other' })
  ),
  links: page(
    el(
      'ul',
      {},
      el('li', {}, el('a', { href: '/a' }, 'Say "hi" it\'s')),
      el('li', {}, el('a', { href: '/b' }, 'Blog')),
      el('li', {}, el('a', { href: '/c' }, 'Blog'))
    )
  ),
  unrendered: page(
    el('style', {}, 'p { color: red }'),
    el('noscript', {}, el('a', { href: '/x' }, 'Enable JS')),
    el('div', { hidden: '' }, el('button', {}, 'Hidden')),
    el('div', { style: 'color: red; display: none' }, el('button', {}, 'Off')),
    el(
      'div',
      { style: 'display: none; display: block' },
      el('button', {}, 'Shown')
    ),
    el(
      'div',
      { style: 'visibility: hidden !important; visibility: visible' },
      el('button', {}, 'Important')
    ),
    el('input', { type: 'hidden', name: 'csrf' }),
    el('button', { id: 'go' }, el('span', {}, 'Submit')),
    el('img', { alt: 'Logo' })
  ),
  escapedId: page(el('button', { id: '1st:item' }), el('button', {})),
  propertyNames: page(
    el('constructor', {}, 'Plain text'),
    el('input', { type: '__proto__', name: 'q' })
  )
}
