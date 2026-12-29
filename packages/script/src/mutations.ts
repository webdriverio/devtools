// Serialization of MutationObserver records into the `TraceMutation` wire shape
// the app's replay consumes. Split out of index.ts so the wire shape can be
// tested without running the collector's top-level bootstrap.

import { REMOVED_COMMENT, REMOVED_EMPTY_TEXT } from '@wdio/devtools-shared'

import { assignRef, getRef, parseFragment, REF_ATTR } from './utils.js'
import { log } from './logger.js'
import { pageMask } from './masking.js'

declare global {
  interface TraceMutation {
    /**
     * `characterData` only: the mutated Text node's index among its parent's
     * `childNodes`. A Text node carries no ref of its own, so `target` holds its
     * PARENT element's ref and this addresses the child within it.
     */
    childIndex?: number
  }
}

/**
 * A `characterData` mutation the collector was able to address. `target` is the
 * parent ELEMENT's ref, never the mutated node's — the replay resolves the
 * element, then the child at `childIndex`, and patches that node's data alone.
 */
export interface TextMutation extends TraceMutation {
  type: 'characterData'
  target: string
  childIndex: number
}

/** Observed by the collector. `characterData` is what a framework's text patch
 *  (`textNode.data = …`) produces — without it those changes never reach the
 *  trace at all. `characterDataOldValue` is deliberately off: nothing on the
 *  replay side reads `oldValue`, and carrying it would roughly double the bytes
 *  a text-heavy page spends against the mutation-stream cap. */
export const MUTATION_OBSERVER_CONFIG: MutationObserverInit = {
  attributes: true,
  childList: true,
  characterData: true,
  subtree: true
}

/**
 * The subtree the collector observes: `documentElement`, never `body`.
 *
 * A bundler's lazily loaded CSS lands in `<head>` — Vite's dev client appends a
 * `<style>` it has filled with text, a production route chunk appends a
 * `<link rel="stylesheet">` — and the anchor is serialized as soon as `body`
 * exists, which is before any of that runs. A body-rooted observer reported
 * neither insertion, so the replay held no stylesheet at all and every route
 * rendered as raw HTML while its `body` content replayed correctly.
 *
 * Read through a function so the tests observe the same root production does; a
 * regression to `body` then fails there instead of silently unstyling the replay.
 */
export function observedRoot(): Element {
  return document.documentElement
}

/** Where a Text node lives, in terms the replay can resolve. Undefined when the
 *  parent carries no ref (or there is no parent) — the node is unaddressable. */
function textNodeAddress(
  text: Node
): { target: string; childIndex: number } | undefined {
  const parent = text.parentNode
  const target = parent && getRef(parent)
  if (!parent || !target) {
    return undefined
  }
  return {
    target,
    childIndex: Array.from(parent.childNodes).indexOf(text as ChildNode)
  }
}

/** Records worth serializing. The ref attribute `assignRef` stamps is our own
 *  bookkeeping, and an unaddressable text change would cost bytes for a record
 *  the replay could never apply. */
export function shouldCapture(m: MutationRecord): boolean {
  if (m.attributeName === REF_ATTR) {
    return false
  }
  return m.type !== 'characterData' || Boolean(textNodeAddress(m.target))
}

/** True when `node` is, or sits inside, a subtree this batch already added. */
function coveredByAddedSubtree(node: Node | null, added: Set<Node>): boolean {
  for (let current = node; current; current = current.parentNode) {
    if (added.has(current)) {
      return true
    }
  }
  return false
}

/** Drop the records another record's payload already carries: a batch is
 *  serialized at CALLBACK time, so an added subtree holds every descendant the
 *  same batch went on to insert, and replaying those insertions too grafts the
 *  content in once per level. Every record describes that one final DOM, so
 *  order within the batch is irrelevant and this filters against all of them. */
export function dropCoveredRecords(
  records: MutationRecord[]
): MutationRecord[] {
  const added = new Set<Node>()
  for (const m of records) {
    if (m.type !== 'childList') {
      continue
    }
    for (const node of Array.from(m.addedNodes)) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        added.add(node)
      }
    }
  }
  if (added.size === 0) {
    return records
  }
  return records.filter((m) => !coveredByAddedSubtree(m.target, added))
}

/** A removed attribute stays `undefined`, never `''`, which would replay a cleared boolean attribute as still set. */
function attributeValueOf(m: MutationRecord): string | undefined {
  const target = m.target as Element
  const value = target.getAttribute(m.attributeName!) ?? undefined
  return value !== undefined &&
    pageMask.masksAttribute(target, m.attributeName!)
    ? pageMask.maskValue(value)
    : value
}

/** A Text node's own data (its `textContent`), not its parent's whole text. */
function textContentOf(text: Node): string {
  const data = text.textContent || ''
  return pageMask.masksTextUnder(text.parentNode)
    ? pageMask.maskText(data)
    : data
}

function removedRef(node: Node) {
  if (node.nodeType === Node.COMMENT_NODE) {
    return REMOVED_COMMENT
  }
  return node.nodeType === Node.TEXT_NODE && !node.textContent
    ? REMOVED_EMPTY_TEXT
    : getRef(node)
}

export function serializeMutation(
  m: MutationRecord,
  timestamp: number
): TraceMutation {
  const textMasked =
    m.addedNodes.length > 0 && pageMask.masksTextUnder(m.target)
  const addedNodes = Array.from(m.addedNodes).map((node) => {
    if (node.nodeType === Node.ELEMENT_NODE) {
      assignRef(node as Element)
    }
    return parseFragment(node as Element, textMasked)
  })
  const removedNodes = Array.from(m.removedNodes).map(removedRef)
  // A characterData record's target is the mutated Text node, which has no
  // attributes and so no ref: address it through its parent element instead.
  const address =
    m.type === 'characterData' ? textNodeAddress(m.target) : undefined
  const target = address ? address.target : getRef(m.target)
  const previousSibling = m.previousSibling ? getRef(m.previousSibling) : null
  const nextSibling = m.nextSibling ? getRef(m.nextSibling) : null
  const attributeValue =
    m.type === 'attributes' ? attributeValueOf(m) : undefined
  const newTextContent =
    m.type === 'characterData' ? textContentOf(m.target) : undefined
  log(`added mutation: ${m.type}`)
  return {
    type: m.type,
    attributeName: m.attributeName,
    attributeNamespace: m.attributeNamespace,
    oldValue: m.oldValue,
    addedNodes,
    target,
    childIndex: address?.childIndex,
    removedNodes,
    previousSibling,
    nextSibling,
    timestamp,
    attributeValue,
    newTextContent
  } as TraceMutation
}
