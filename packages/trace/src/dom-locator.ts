// The locator the page-side accessibility walk (`accessibilityTreeScript` in shared) gives an element, computed over a
// resolved document: its own text as XPath when that singles it out, else a unique CSS attribute or class, else its
// place in the page. A trace from another tool names no runner, so this is the text-first XPath dialect.

import {
  ARIA_LABEL_LOCATOR_MAX_CHARS,
  POSITIONAL_LOCATOR_MAX_STEPS,
  TEXT_LOCATOR_MAX_CHARS
} from '@wdio/devtools-shared'

import { classesOf, collapsedText, type DomIndex } from './dom-index.js'
import type { DomElement } from './trace-reader-types.js'

const isDigit = (code: number) => code >= 0x30 && code <= 0x39

/** `CSS.escape`, which a page has and a reader outside one does not. */
function cssEscape(value: string): string {
  let escaped = ''
  for (let at = 0; at < value.length; at++) {
    const char = value[at]!
    const code = value.charCodeAt(at)
    const leadingDigit =
      isDigit(code) && (at === 0 || (at === 1 && value.charCodeAt(0) === 0x2d))
    if (code === 0) {
      escaped += '�'
    } else if (code < 0x20 || code === 0x7f || leadingDigit) {
      escaped += `\\${code.toString(16)} `
    } else if (code >= 0x80 || /[\w-]/.test(char)) {
      escaped += value === '-' ? '\\-' : char
    } else {
      escaped += `\\${char}`
    }
  }
  return escaped
}

/** XPath 1.0 has no string escape, so a value holding both quote kinds is stitched from single-kind literals. */
function xpathTextLiteral(value: string): string {
  if (!value.includes('"')) {
    return `"${value}"`
  }
  if (!value.includes("'")) {
    return `'${value}'`
  }
  const pieces = value
    .split('"')
    .flatMap((part, at, parts) => [
      ...(part ? [`"${part}"`] : []),
      ...(at < parts.length - 1 ? ["'\"'"] : [])
    ])
  return pieces.length > 1 ? `concat(${pieces.join(', ')})` : pieces[0]!
}

/** Whether a same-tag ancestor holds the element, whose text then always contains the element's own. */
function insideSameTag(index: DomIndex, element: DomElement): boolean {
  for (let at = index.parentOf.get(element); at; at = index.parentOf.get(at)) {
    if (at.tag === element.tag) {
      return true
    }
  }
  return false
}

function textLocator(index: DomIndex, element: DomElement): string | null {
  const text = collapsedText(index.textOf(element))
  if (
    !text ||
    text.length > TEXT_LOCATOR_MAX_CHARS ||
    index.isTextCut(element) ||
    insideSameTag(index, element)
  ) {
    return null
  }
  const unique = index.isUnique(
    ['text', element.tag, text],
    index.byTag.get(element.tag) ?? [],
    // A cut text may hold the searched one past the cut, so it counts as a match.
    (other) => index.isTextCut(other) || index.textOf(other).includes(text),
    // Searching a long text costs as many checks as it reads kilobytes.
    (other) => 1 + (index.textOf(other).length >> 10)
  )
  return unique
    ? `//${element.tag}[contains(., ${xpathTextLiteral(text)})]`
    : null
}

function classLocator(index: DomIndex, element: DomElement): string | null {
  const { tag } = element
  const classes = classesOf(element)
  const single = classes.find((name) => index.countOf('class', name, tag) === 1)
  if (single !== undefined) {
    return `${tag}.${cssEscape(single)}`
  }
  const pair = classes.slice(0, 2)
  const unique =
    pair.length === 2 &&
    index.isUnique(
      ['class', tag, ...pair],
      index.byTag.get(tag) ?? [],
      (other) => pair.every((name) => classesOf(other).includes(name))
    )
  return unique
    ? `${tag}${pair.map((name) => `.${cssEscape(name)}`).join('')}`
    : null
}

/** The meaning-bearing CSS forms, each only when it singles the element out. */
function semanticLocator(index: DomIndex, element: DomElement): string | null {
  const { tag, attributes } = element
  const label = attributes['aria-label']
  if (
    label &&
    label.length <= ARIA_LABEL_LOCATOR_MAX_CHARS &&
    index.countOf('aria-label', label) === 1
  ) {
    return `[aria-label="${cssEscape(label)}"]`
  }
  const testId = attributes['data-testid']
  if (testId && index.countOf('data-testid', testId) === 1) {
    return `[data-testid="${cssEscape(testId)}"]`
  }
  if (attributes.id && index.byId.get(attributes.id)?.length === 1) {
    return `#${cssEscape(attributes.id)}`
  }
  for (const name of ['name', 'type']) {
    const value = attributes[name]
    if (value && index.countOf(name, value, tag) === 1) {
      return `${tag}[${name}="${cssEscape(value)}"]`
    }
  }
  return classLocator(index, element)
}

/** A `:nth-of-type` path of up to four steps, stopping at an id: it always resolves, though it carries no meaning. */
function positionalLocator(index: DomIndex, element: DomElement): string {
  const path: string[] = []
  let current: DomElement | undefined = element
  while (current && current !== index.root) {
    if (current.attributes.id) {
      path.unshift(`#${cssEscape(current.attributes.id)}`)
      break
    }
    const parent = index.parentOf.get(current)
    const place = index.placeOf.get(current)
    path.unshift(
      place && place.of > 1
        ? `${current.tag}:nth-of-type(${place.nth})`
        : current.tag
    )
    current = parent
    if (path.length >= POSITIONAL_LOCATOR_MAX_STEPS) {
      break
    }
  }
  return path.join(' > ')
}

export function domLocator(index: DomIndex, element: DomElement): string {
  return (
    textLocator(index, element) ??
    semanticLocator(index, element) ??
    positionalLocator(index, element)
  )
}
