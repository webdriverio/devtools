// Rebuilds a recorded page from the collector's mutation records, without a browser. The dashboard's own replay
// (`packages/app/src/components/browser/mutation-replay.ts`) follows the same rules on a real document.

import type { TraceMutation } from '@wdio/devtools-shared'

import { domSnapshotText } from './dom-snapshot-text.js'
import { isPlainRecord } from './is-record.js'
import type { DomElement, DomNode } from './trace-reader-types.js'

const REF_ATTRIBUTE = 'data-wdio-ref'

/** Bounds what a page nested by a script can cost. */
const MAX_DEPTH = 512

/** A captured node as `packages/script` writes it: a text, or `{ type, props }` with its children in `props`, none, one or an array. A wrapper without a type stands for its children. */
function nodesOf(captured: unknown, depth = 0): DomNode[] {
  if (typeof captured === 'string') {
    return [captured]
  }
  if (!isPlainRecord(captured) || depth > MAX_DEPTH) {
    return []
  }
  const { children, ...props } = isPlainRecord(captured.props)
    ? captured.props
    : {}
  const list = Array.isArray(children)
    ? children
    : children === undefined
      ? []
      : [children]
  const nodes = list.flatMap((child) => nodesOf(child, depth + 1))
  if (typeof captured.type !== 'string') {
    return nodes
  }
  const attributes = Object.fromEntries(
    Object.entries(props).flatMap(([name, value]) =>
      typeof value === 'string' ? [[name, value]] : []
    )
  )
  return [{ tag: captured.type, attributes, children: nodes }]
}

/** Whether a record is a whole new document, which a page's replay starts from. */
export const opensPage = ({ type, target, addedNodes }: TraceMutation) =>
  type === 'childList' && !target && addedNodes.length === 1

/** One browser page as its records leave it, applied in the order they were captured. */
export class ReplayedPage {
  #root: DomElement | undefined
  #url: string | undefined
  #byRef = new Map<string, { element: DomElement; parent?: DomElement }>()

  apply(mutation: TraceMutation): void {
    const { type, target } = mutation
    if (opensPage(mutation)) {
      this.#open(mutation.addedNodes[0], mutation.url)
      return
    }
    const element = target && this.#byRef.get(target)?.element
    if (!element) {
      return
    }
    if (type === 'attributes') {
      this.#setAttribute(element, mutation)
    } else if (type === 'characterData') {
      this.#setText(element, mutation)
    } else {
      this.#changeChildren(element, mutation)
    }
  }

  /** What building `text` costs, roughly: it walks them all. */
  countElements(): number {
    const count = ({ children }: DomElement): number =>
      children.reduce(
        (sum, child) => sum + (typeof child === 'string' ? 0 : count(child)),
        1
      )
    return this.#root ? count(this.#root) : 0
  }

  /** The page's accessibility text with locators, as a trace's snapshots hold it; undefined before the first document. */
  text(): string | undefined {
    return this.#root && domSnapshotText(this.#root, this.#url)
  }

  #open(captured: unknown, url: string | undefined): void {
    const root = nodesOf(captured).find((node) => typeof node !== 'string')
    if (root) {
      this.#byRef.clear()
      this.#root = root
      this.#url = url ?? this.#url
      this.#index(root)
    }
  }

  #index(element: DomElement, parent?: DomElement): void {
    const ref = element.attributes[REF_ATTRIBUTE]
    if (ref) {
      this.#byRef.set(ref, { element, ...(parent ? { parent } : {}) })
    }
    for (const child of element.children) {
      if (typeof child !== 'string') {
        this.#index(child, element)
      }
    }
  }

  /** Lets go of a removed subtree; an element put back elsewhere is held by its new record. */
  #forget(element: DomElement): void {
    const ref = element.attributes[REF_ATTRIBUTE]
    if (ref && this.#byRef.get(ref)?.element === element) {
      this.#byRef.delete(ref)
    }
    for (const child of element.children) {
      if (typeof child !== 'string') {
        this.#forget(child)
      }
    }
  }

  #setAttribute({ attributes }: DomElement, mutation: TraceMutation): void {
    const { attributeName: name, attributeValue: value } = mutation
    if (!name) {
      return
    }
    // The collector reports a cleared checkbox as "false".
    if (value === undefined || (name === 'checked' && value === 'false')) {
      delete attributes[name]
    } else {
      attributes[name] = value
    }
  }

  // A text has no ref: it is named by its place in its parent.
  #setText({ children }: DomElement, mutation: TraceMutation): void {
    const { childIndex } = mutation as { childIndex?: number }
    if (childIndex !== undefined && typeof children[childIndex] === 'string') {
      children[childIndex] = mutation.newTextContent ?? ''
    }
  }

  #changeChildren(element: DomElement, mutation: TraceMutation): void {
    const { children } = element
    // Removals first: a removed text has no ref, so it is the first text left, which an added one must not be.
    for (const ref of mutation.removedNodes) {
      const removed = ref ? this.#byRef.get(ref) : undefined
      const at = ref
        ? removed?.parent === element
          ? children.indexOf(removed.element)
          : -1
        : children.findIndex((child) => typeof child === 'string')
      if (at !== -1) {
        children.splice(at, 1)
        if (removed) {
          this.#forget(removed.element)
        }
      }
    }
    const next = mutation.nextSibling && this.#byRef.get(mutation.nextSibling)
    const before = next ? children.indexOf(next.element) : -1
    const added = mutation.addedNodes.flatMap((node) => nodesOf(node))
    children.splice(before === -1 ? children.length : before, 0, ...added)
    for (const node of added) {
      if (typeof node !== 'string') {
        this.#index(node, element)
      }
    }
  }
}
