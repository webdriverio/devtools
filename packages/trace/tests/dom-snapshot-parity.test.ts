// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest'
import {
  accessibilityTreeScript,
  type AccessibilityNode
} from '@wdio/devtools-shared'

import { serializeWebSnapshot } from '../src/a11y-snapshot.js'
import { domSnapshotText } from '../src/dom-snapshot-text.js'
import type { DomElement } from '../src/trace-reader-types.js'
import { DOM_PAGES } from './fixtures/dom-pages.js'

// happy-dom's selector parser rejects a CSS escape such as `#\\31 st`, which the page script queries for that page.
const PARITY_PAGES = Object.entries(DOM_PAGES).filter(
  ([name]) => name !== 'escapedId'
)

/** Hides what a browser's own stylesheet hides, which happy-dom does not. */
const BROWSER_HIDDEN = 'head, script, style, noscript, template, [hidden]'

function render(element: DomElement): Element {
  const node = document.createElement(element.tag)
  for (const [name, value] of Object.entries(element.attributes)) {
    node.setAttribute(name, value)
  }
  for (const child of element.children) {
    node.append(typeof child === 'string' ? child : render(child))
  }
  return node
}

/** The page script's text over `doc` loaded in the document, serialized as the port serializes its own. */
function pageScriptText(doc: DomElement): string {
  for (const part of doc.children) {
    if (typeof part !== 'string') {
      const target = part.tag === 'head' ? document.head : document.body
      target.replaceChildren(...render(part).childNodes)
    }
  }
  const nodes = new Function(
    `return ${accessibilityTreeScript(false)}`
  )() as AccessibilityNode[]
  return serializeWebSnapshot(
    nodes,
    { title: document.title },
    { locateHeadings: true }
  )
}

describe('the port of the accessibility walk', () => {
  beforeAll(() => {
    const checkVisibility = Element.prototype.checkVisibility
    Element.prototype.checkVisibility = function (options) {
      return (
        checkVisibility.call(this, options) && !this.closest(BROWSER_HIDDEN)
      )
    }
  })

  it.each(PARITY_PAGES)(
    'gives the roles, names and locators the page script gives (%s)',
    (_, doc) => {
      expect(domSnapshotText(doc)).toBe(pageScriptText(doc))
    }
  )
})
