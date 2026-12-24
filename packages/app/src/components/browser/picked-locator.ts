import {
  ARIA_LABEL_LOCATOR_MAX_CHARS,
  locatorDialect,
  TEXT_LOCATOR_MAX_CHARS,
  type TestRunnerId
} from '@wdio/devtools-shared'

import { matchSelector } from './selector-match.js'

/** What a test acts on: an icon or label inside one of these stands for the whole control. */
const CONTROL =
  'a[href], button, input, select, textarea, summary, option, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"]'

export const pickedElement = (at: Element): Element => at.closest(CONTROL) ?? at

/** XPath 1.0 has no string escape, so a value holding both quote kinds is stitched from single-kind literals. */
function xpathText(value: string): string {
  if (!value.includes('"')) {
    return `"${value}"`
  }
  if (!value.includes("'")) {
    return `'${value}'`
  }
  const pieces = value.match(/[^"]+|"/g) ?? []
  return `concat(${pieces.map((piece) => (piece === '"' ? "'\"'" : `"${piece}"`)).join(', ')})`
}

function* byText(
  element: Element,
  tag: string,
  runner?: TestRunnerId
): Generator<string> {
  const text = (element.textContent ?? '').trim().replace(/\s+/g, ' ')
  if (!text || text.length > TEXT_LOCATOR_MAX_CHARS) {
    return
  }
  yield locatorDialect(runner).text === 'webdriverio' && !text.includes('"')
    ? `${tag}*=${text}`
    : `//${tag}[contains(., ${xpathText(text)})]`
}

function* byAttribute(element: Element, tag: string): Generator<string> {
  const label = element.getAttribute('aria-label')
  if (label && label.length <= ARIA_LABEL_LOCATOR_MAX_CHARS) {
    yield `[aria-label="${CSS.escape(label)}"]`
  }
  const testId = element.getAttribute('data-testid')
  if (testId) {
    yield `[data-testid="${CSS.escape(testId)}"]`
  }
  if (element.id) {
    yield `#${CSS.escape(element.id)}`
  }
  for (const name of ['name', 'type']) {
    const value = element.getAttribute(name)
    if (value) {
      yield `${tag}[${name}="${CSS.escape(value)}"]`
    }
  }
  const classes = Array.from(
    element.classList,
    (name) => `.${CSS.escape(name)}`
  )
  yield* classes.map((name) => tag + name)
  if (classes.length > 1) {
    yield tag + classes.slice(0, 2).join('')
  }
}

/** The element's place in the page, one ancestor longer each time, up to the root, where it is always unique. */
function* byPlace(element: Element): Generator<string> {
  let path = ''
  for (let at: Element | null = element; at; at = at.parentElement) {
    const tag = CSS.escape(at.localName)
    const twins = Array.from(at.parentElement?.children ?? []).filter(
      (sibling) => sibling.localName === at?.localName
    )
    const id = at.id && `#${CSS.escape(at.id)}`
    // An id the page uses twice tells none of its elements apart.
    const step =
      id && at.ownerDocument.querySelectorAll(id).length === 1
        ? id
        : twins.length > 1
          ? `${tag}:nth-of-type(${twins.indexOf(at) + 1})`
          : tag
    path = path ? `${step} > ${path}` : step
    yield path
  }
}

/**
 * A locator that finds `element`, and only it, in its page: by the rules of the page-side accessibility walk
 * (`accessibilityTreeScript` in shared) and in their order, else by the shortest path that is unique.
 */
export function pickedLocator(element: Element, runner?: TestRunnerId): string {
  const doc = element.ownerDocument
  const tag = element.localName
  const text = byText(element, tag, runner)
  const attributes = byAttribute(element, tag)
  const textFirst = locatorDialect(runner).textBranch === 'first'
  let last = tag
  for (const candidates of [
    ...(textFirst ? [text, attributes] : [attributes, text]),
    byPlace(element)
  ]) {
    for (const candidate of candidates) {
      last = candidate
      const match = matchSelector(doc, candidate, runner)
      if (
        'elements' in match &&
        match.elements.length === 1 &&
        match.elements[0] === element
      ) {
        return candidate
      }
    }
  }
  return last
}
