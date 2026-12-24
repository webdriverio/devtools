// Lookups over a resolved document that the page's own DOM answers in the browser: parents, ids, tags, text and
// counts. Each count is built in one pass on first use, so locating every control of a page stays linear.

import type { DomElement } from './trace-reader-types.js'

/** What a document's text and class-pair locator searches may spend, in element checks; past it they give way to a positional one. */
const MAX_LOCATOR_CHECKS = 200_000
/** Bounds an element's text, which references can make longer than a string holds; far past any name or text locator. */
export const MAX_TEXT_CHARS = 1 << 16

export interface DomIndex {
  root: DomElement
  /** Every element, in document order. */
  elements: DomElement[]
  parentOf: Map<DomElement, DomElement>
  byTag: Map<string, DomElement[]>
  byId: Map<string, DomElement[]>
  /** The element's 1-based place among its parent's children of its tag, and how many there are. */
  placeOf: Map<DomElement, { nth: number; of: number }>
  /** The element's `textContent`, cut at `MAX_TEXT_CHARS`. */
  textOf: (element: DomElement) => string
  /** Whether `textOf` cut the element's text, which then cannot prove a text search unique. */
  isTextCut: (element: DomElement) => boolean
  /** How many elements, of `tag` or of any tag when it is undefined, carry `value` in `attribute` (one of its classes for `class`). */
  countOf: (attribute: string, value: string, tag?: string) => number
  /** The first label whose `for` names `id`. */
  labelFor: (id: string) => DomElement | undefined
  /** Whether exactly one element of `pool` matches, asked once per `query`; false once the document's check budget is spent, each check costing `weigh` (1 unless named). */
  isUnique: (
    query: readonly string[],
    pool: readonly DomElement[],
    matches: (element: DomElement) => boolean,
    weigh?: (element: DomElement) => number
  ) => boolean
}

function push<K>(map: Map<K, DomElement[]>, key: K, element: DomElement) {
  const list = map.get(key)
  if (list) {
    list.push(element)
  } else {
    map.set(key, [element])
  }
}

export const classesOf = (element: DomElement): string[] =>
  (element.attributes.class ?? '').trim().split(/\s+/).filter(Boolean)

function placeChildren(parent: DomElement, places: DomIndex['placeOf']): void {
  const counts = new Map<string, number>()
  for (const child of parent.children) {
    if (typeof child !== 'string') {
      const nth = (counts.get(child.tag) ?? 0) + 1
      counts.set(child.tag, nth)
      places.set(child, { nth, of: 0 })
    }
  }
  for (const child of parent.children) {
    if (typeof child !== 'string') {
      places.get(child)!.of = counts.get(child.tag)!
    }
  }
}

function textIndex(): Pick<DomIndex, 'textOf' | 'isTextCut'> {
  const texts = new Map<DomElement, string>()
  const cut = new Set<DomElement>()
  const textOf = (element: DomElement): string => {
    let text = texts.get(element)
    if (text === undefined) {
      text = ''
      for (const child of element.children) {
        text += typeof child === 'string' ? child : textOf(child)
        if (text.length >= MAX_TEXT_CHARS) {
          text = text.slice(0, MAX_TEXT_CHARS)
          cut.add(element)
          break
        }
      }
      texts.set(element, text)
    }
    return text
  }
  return { textOf, isTextCut: (element) => cut.has(element) }
}

/** Counts of each attribute value, per tag and over the document, each table built in one pass on first use. */
function attributeCounts(
  elements: readonly DomElement[],
  byTag: Map<string, DomElement[]>
): DomIndex['countOf'] {
  const tables = new Map<string, Map<string, number>>()
  const tableOf = (attribute: string, tag?: string) => {
    const table = new Map<string, number>()
    const pool = tag === undefined ? elements : (byTag.get(tag) ?? [])
    for (const element of pool) {
      const values =
        attribute === 'class'
          ? new Set(classesOf(element))
          : [element.attributes[attribute]]
      for (const value of values) {
        if (value !== undefined) {
          table.set(value, (table.get(value) ?? 0) + 1)
        }
      }
    }
    return table
  }
  return (attribute, value, tag) => {
    const key = JSON.stringify([attribute, tag ?? null])
    let table = tables.get(key)
    if (!table) {
      table = tableOf(attribute, tag)
      tables.set(key, table)
    }
    return table.get(value) ?? 0
  }
}

function uniqueness(): DomIndex['isUnique'] {
  const answers = new Map<string, boolean>()
  let budget = MAX_LOCATOR_CHECKS
  return (query, pool, matches, weigh = () => 1) => {
    const key = JSON.stringify(query)
    let unique = answers.get(key)
    if (unique === undefined) {
      let found = 0
      let at = 0
      while (at < pool.length && found < 2 && budget > 0) {
        const element = pool[at++]!
        budget -= weigh(element)
        found += matches(element) ? 1 : 0
      }
      // A search the budget stopped before the pool's end proves nothing, so it does not count as unique.
      unique = found === 1 && at === pool.length
      answers.set(key, unique)
    }
    return unique
  }
}

export function indexDom(root: DomElement): DomIndex {
  const parentOf = new Map<DomElement, DomElement>()
  const byTag = new Map<string, DomElement[]>()
  const byId = new Map<string, DomElement[]>()
  const placeOf: DomIndex['placeOf'] = new Map()
  const elements: DomElement[] = []
  const visit = (element: DomElement): void => {
    elements.push(element)
    push(byTag, element.tag, element)
    if (element.attributes.id) {
      push(byId, element.attributes.id, element)
    }
    placeChildren(element, placeOf)
    for (const child of element.children) {
      if (typeof child !== 'string') {
        parentOf.set(child, element)
        visit(child)
      }
    }
  }
  visit(root)
  let labels: Map<string, DomElement> | undefined
  const labelFor = (id: string) => {
    // Reversed, so the first label for an id is the one kept.
    labels ??= new Map(
      (byTag.get('label') ?? [])
        .filter((label) => label.attributes.for !== undefined)
        .reverse()
        .map((label) => [label.attributes.for!, label])
    )
    return labels.get(id)
  }
  return {
    root,
    elements,
    parentOf,
    byTag,
    byId,
    placeOf,
    ...textIndex(),
    countOf: attributeCounts(elements, byTag),
    labelFor,
    isUnique: uniqueness()
  }
}

/** The element or its nearest ancestor whose tag is one of `tags`, as `Element.closest` finds it by tag. */
export function closestTag(
  index: DomIndex,
  element: DomElement,
  tags: readonly string[]
): DomElement | undefined {
  for (
    let at: DomElement | undefined = element;
    at;
    at = index.parentOf.get(at)
  ) {
    if (tags.includes(at.tag)) {
      return at
    }
  }
  return undefined
}

/** Text as the page scripts compare it: trimmed, each run of whitespace one space. */
export function collapsedText(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}
