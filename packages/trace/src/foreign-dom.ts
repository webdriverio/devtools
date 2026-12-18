// Resolves the DOM snapshots another test tool writes (`frame-snapshot` events) into documents. A node is a text
// string, `[tag, attributes?, ...children]`, or `[[offset, index]]`: the node at `index` of the snapshot `offset`
// places earlier in the same frame, nodes numbered in post-order over that snapshot's own text and element nodes.

import { isPlainRecord } from './is-record.js'
import type { DomElement, DomNode } from './trace-reader-types.js'

/** Bounds what a hostile zip can make one document cost: references may share a subtree any number of times. */
const MAX_NODES = 50_000
const MAX_DEPTH = 256

function referenceOf(node: unknown): [number, number] | undefined {
  const ref = Array.isArray(node) ? node[0] : undefined
  return Array.isArray(ref) &&
    Number.isInteger(ref[0]) &&
    Number.isInteger(ref[1])
    ? [ref[0], ref[1]]
    : undefined
}

function isElement(node: unknown): node is [string, ...unknown[]] {
  return Array.isArray(node) && typeof node[0] === 'string'
}

/** Where the element's own children start, after its attributes when it has any. */
function childStart(node: [string, ...unknown[]]): number {
  return isPlainRecord(node[1]) ? 2 : 1
}

function attributesOf(node: [string, ...unknown[]]): Record<string, string> {
  const attributes: Record<string, string> = {}
  if (isPlainRecord(node[1])) {
    for (const [name, value] of Object.entries(node[1])) {
      if (typeof value === 'string') {
        attributes[name] = value
      }
    }
  }
  return attributes
}

/** A snapshot's own text and element nodes in post-order, the numbering a reference indexes; every node is numbered, however deep, so the numbering matches the writer's. */
function postOrder(html: unknown): unknown[] {
  const nodes: unknown[] = []
  const stack: { node: unknown; visited: boolean }[] = [
    { node: html, visited: false }
  ]
  while (stack.length) {
    const top = stack.pop()!
    if (typeof top.node === 'string' || top.visited) {
      nodes.push(top.node)
    } else if (isElement(top.node)) {
      stack.push({ node: top.node, visited: true })
      const start = childStart(top.node)
      for (let at = top.node.length - 1; at >= start; at--) {
        stack.push({ node: top.node[at], visited: false })
      }
    }
  }
  return nodes
}

/** A resolved document, whether it was cut at the node or depth limit, and the nodes resolving it visited. */
export interface FrameDocument {
  root: DomElement
  truncated: boolean
  visited: number
}

export interface FrameDocuments {
  /** The snapshot at `at`, resolved. */
  documentAt: (at: number) => FrameDocument | undefined
  /** The element the snapshot's root is, past a whole-document reference: two snapshots with the same one resolve alike. */
  rootOf: (at: number) => unknown
}

/** The node a reference names and the snapshot it came from, or undefined when it names no earlier snapshot. */
type Referenced = (
  ref: [number, number],
  from: number
) => [unknown, number] | undefined

/** The snapshot `html` taken at `at`, resolved within the node and depth limits. */
function resolveDocument(
  html: unknown,
  at: number,
  referenced: Referenced
): FrameDocument | undefined {
  let budget = MAX_NODES
  let truncated = false
  // Every visit is charged, references and nodes that are not elements too, so a subtree shared many times cannot multiply the work.
  const resolve = (
    node: unknown,
    from: number,
    depth: number
  ): DomNode | undefined => {
    if (budget-- <= 0 || depth > MAX_DEPTH) {
      truncated = true
      return undefined
    }
    if (typeof node === 'string') {
      return node
    }
    const ref = referenceOf(node)
    if (ref) {
      const found = referenced(ref, from)
      return found && resolve(found[0], found[1], depth)
    }
    if (!isElement(node)) {
      return undefined
    }
    const children: DomNode[] = []
    for (let child = childStart(node); child < node.length; child++) {
      if (budget <= 0) {
        truncated = true
        break
      }
      const resolved = resolve(node[child], from, depth + 1)
      if (resolved !== undefined) {
        children.push(resolved)
      }
    }
    return {
      tag: node[0].toLowerCase(),
      attributes: attributesOf(node),
      children
    }
  }
  const root = resolve(html, at, 0)
  return typeof root === 'object'
    ? { root, truncated, visited: MAX_NODES - Math.max(budget, 0) }
    : undefined
}

/** One frame's snapshots, in the order they were taken, resolved on demand. */
export function frameDocuments(htmls: readonly unknown[]): FrameDocuments {
  const numbered = new Map<number, unknown[]>()
  const nodesOf = (at: number) => {
    let nodes = numbered.get(at)
    if (!nodes) {
      nodes = postOrder(htmls[at])
      numbered.set(at, nodes)
    }
    return nodes
  }
  // Only an earlier snapshot is referenced, so resolving always ends.
  const referenced: Referenced = ([offset, index], from) =>
    offset > 0 && offset <= from
      ? [nodesOf(from - offset)[index], from - offset]
      : undefined
  return {
    documentAt: (at) => resolveDocument(htmls[at], at, referenced),
    rootOf: (at) => {
      const ref = referenceOf(htmls[at])
      return ref ? referenced(ref, at)?.[0] : htmls[at]
    }
  }
}
