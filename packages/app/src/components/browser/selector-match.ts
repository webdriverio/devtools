import { selectorQuery, type TestRunnerId } from '@wdio/devtools-shared'

import { PLAYER_MARK_SELECTOR } from './element-overlay.js'

/** `XPathResult.ORDERED_NODE_SNAPSHOT_TYPE`. */
const XPATH_ORDERED_SNAPSHOT = 7

export type SelectorMatch =
  | { elements: Element[] }
  /** Not something the page could be asked. */
  | { problem: string }

function byXPath(doc: Document, expression: string): Element[] {
  const found = doc.evaluate(
    expression,
    doc,
    null,
    XPATH_ORDERED_SNAPSHOT,
    null
  )
  return Array.from({ length: found.snapshotLength }, (_, at) =>
    found.snapshotItem(at)
  ).filter((node): node is Element => node?.nodeType === 1)
}

/** What `query` finds in the page as it was replayed: a box drawn on it could be the last child, or shift the count. */
function withoutMarks<T>(doc: Document, query: () => T): T {
  const marks = Array.from(
    doc.querySelectorAll(PLAYER_MARK_SELECTOR),
    (mark) => ({ mark, parent: mark.parentNode, next: mark.nextSibling })
  )
  marks.forEach(({ mark }) => mark.remove())
  try {
    return query()
  } finally {
    // Last first, so that the one each stood before is back already.
    marks
      .reverse()
      .forEach(({ mark, parent, next }) => parent?.insertBefore(mark, next))
  }
}

/** Every element of a replayed page `selector` matches, in document order, as `runner` would find them. */
export function matchSelector(
  doc: Document,
  selector: string,
  runner?: TestRunnerId
): SelectorMatch {
  const query = selectorQuery(selector, runner)
  if (query.kind === 'unsupported') {
    return { problem: query.reason }
  }
  try {
    return {
      elements: withoutMarks(doc, () =>
        query.kind === 'xpath'
          ? byXPath(doc, query.value)
          : Array.from(doc.querySelectorAll(query.value))
      )
    }
  } catch {
    return {
      problem: `Not a valid ${query.kind === 'xpath' ? 'XPath' : 'CSS selector'}`
    }
  }
}
