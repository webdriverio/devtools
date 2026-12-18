import { describe, expect, it } from 'vitest'
import {
  ACCESSIBLE_NAME_MAX_CHARS,
  parseSnapshotLine
} from '@wdio/devtools-shared'

import { domSnapshotText } from '../src/dom-snapshot-text.js'
import { DOM_PAGES, el, page } from './fixtures/dom-pages.js'

/** Each node line of a snapshot as role, name and locator. */
function nodesOf(text: string) {
  return text
    .split('\n')
    .map(parseSnapshotLine)
    .filter((node) => node !== null)
    .map(({ role, name, selector }) => ({ role, name, selector }))
}

describe('domSnapshotText', () => {
  it('writes the accessibility tree our snapshots carry, with a locator on each control and heading', () => {
    const doc = DOM_PAGES.checkboxes
    expect(
      domSnapshotText(doc, 'https://the-internet.herokuapp.com/checkboxes')
    ).toBe(
      [
        '[Page: The Internet — https://the-internet.herokuapp.com/checkboxes]',
        '  main',
        '    heading[3] "Checkboxes"  →  //h3[contains(., "Checkboxes")]',
        '    form',
        '      checkbox ∈ "Checkboxes"  →  #checkboxes > input:nth-of-type(1)',
        '      checkbox ∈ "Checkboxes"  →  #checkboxes > input:nth-of-type(2)'
      ].join('\n')
    )
  })

  it('names a control from its aria-label, aria-labelledby, label, alt, placeholder or title', () => {
    const doc = DOM_PAGES.names
    expect(nodesOf(domSnapshotText(doc))).toEqual(
      expect.arrayContaining([
        { role: 'button', name: 'Close', selector: '[aria-label="Close"]' },
        { role: 'textbox', name: 'Hint text', selector: 'input[name="a"]' },
        { role: 'textbox', name: 'Email', selector: '#email' },
        { role: 'radio', name: 'Remember me', selector: 'input[type="radio"]' },
        { role: 'button', name: 'Go', selector: '[data-testid="go"]' },
        { role: 'textbox', name: 'Notes', selector: 'body > textarea' },
        { role: 'combobox', name: 'Size', selector: 'select.picker' }
      ])
    )
  })

  it('names a control from an empty label or a blank placeholder as nothing, as the page does, not from what follows', () => {
    const doc = DOM_PAGES.blankNames
    expect(nodesOf(domSnapshotText(doc))).toEqual([
      { role: 'textbox', name: '', selector: '#q' },
      { role: 'textbox', name: '', selector: 'input[name="r"]' }
    ])
  })

  it('gives no text locator from a text cut short, which may hold the searched text past the cut', () => {
    const doc = page(
      el('div', {}, 'x'.repeat(70_000), 'Go'),
      el('div', { role: 'button', class: 'go' }, 'Go')
    )
    expect(nodesOf(domSnapshotText(doc)).at(-1)).toEqual({
      role: 'button',
      name: 'Go',
      selector: 'div.go'
    })
  })

  it('names the controls inside a label of a long text in bounded time', () => {
    const long = 'x'.repeat(1_000_000)
    const inputs = Array.from({ length: 50 }, (_, at) =>
      el('input', { name: `f${at}` })
    )
    const doc = page(
      el('label', {}, ...Array.from({ length: 200 }, () => long), ...inputs)
    )
    const started = performance.now()
    const names = nodesOf(domSnapshotText(doc))
      .filter(({ role }) => role === 'textbox')
      .map(({ name }) => name)
    expect(performance.now() - started).toBeLessThan(2000)
    expect(names).toHaveLength(50)
    expect(Math.max(...names.map((name) => name.length))).toBe(
      ACCESSIBLE_NAME_MAX_CHARS
    )
  }, 60_000)

  it('names a control from many long aria-labelledby references in bounded time', () => {
    const ids = Array.from({ length: 5000 }, () => 't').join(' ')
    const buttons = Array.from({ length: 50 }, (_, at) =>
      el('button', { 'aria-labelledby': ids, name: `b${at}` })
    )
    const doc = page(el('p', { id: 't' }, 'x'.repeat(60_000)), ...buttons)
    const started = performance.now()
    const names = nodesOf(domSnapshotText(doc)).map(({ name }) => name)
    expect(performance.now() - started).toBeLessThan(2000)
    expect(names.slice(1)).toEqual(Array(50).fill('x'.repeat(200)))
  }, 60_000)

  it('locates a link by its own text when that singles it out, else by its place in the page', () => {
    const doc = DOM_PAGES.links
    expect(nodesOf(domSnapshotText(doc))).toEqual([
      { role: 'list', name: '', selector: undefined },
      { role: 'listitem', name: '', selector: undefined },
      {
        role: 'link',
        name: 'Say "hi" it\'s',
        selector:
          '//a[contains(., concat("Say ", \'"\', "hi", \'"\', " it\'s"))]'
      },
      { role: 'listitem', name: '', selector: undefined },
      {
        role: 'link',
        name: 'Blog',
        selector: 'body > ul > li:nth-of-type(2) > a'
      },
      { role: 'listitem', name: '', selector: undefined },
      {
        role: 'link',
        name: 'Blog',
        selector: 'body > ul > li:nth-of-type(3) > a'
      }
    ])
  })

  it('leaves out what the page does not render, by the winning declaration of an inline style, and the text a control already reads as its name', () => {
    const doc = DOM_PAGES.unrendered
    expect(nodesOf(domSnapshotText(doc))).toEqual([
      {
        role: 'button',
        name: 'Shown',
        selector: '//button[contains(., "Shown")]'
      },
      {
        role: 'button',
        name: 'Submit',
        selector: '//button[contains(., "Submit")]'
      },
      { role: 'img', name: 'Logo', selector: undefined }
    ])
  })

  it('escapes an id that CSS cannot take as written', () => {
    const doc = DOM_PAGES.escapedId
    expect(nodesOf(domSnapshotText(doc))[0]).toEqual({
      role: 'button',
      name: '',
      selector: '#\\31 st\\:item'
    })
  })

  it('gives a tag or input type named like an Object property no role it does not have', () => {
    const doc = DOM_PAGES.propertyNames
    expect(nodesOf(domSnapshotText(doc))).toEqual([
      { role: 'statictext', name: 'Plain text', selector: undefined },
      { role: 'textbox', name: '', selector: 'input[name="q"]' }
    ])
  })

  it('ends the tree with a line saying the page was cut, when it was', () => {
    const lines = domSnapshotText(
      page(el('h1', {}, 'Top')),
      undefined,
      true
    ).split('\n')
    expect(lines.at(-1)).toMatch(/^ {2}statictext "The page was cut/)
  })

  it('builds the tree of a page of many controls in bounded time', () => {
    const cells = Array.from({ length: 20_000 }, (_, at) =>
      el('div', { role: 'button', class: 'cell' }, `Action ${at}`)
    )
    const started = performance.now()
    const lines = domSnapshotText(
      page(el('div', { class: 'grid' }, ...cells))
    ).split('\n')
    expect(performance.now() - started).toBeLessThan(2000)
    expect(lines[1]).toMatch(/^ {4}button "Action 0" {2}→ {2}\S/)
    expect(lines.at(-1)).toMatch(/^ {2}statictext "The page was cut/)
  }, 60_000)
})
