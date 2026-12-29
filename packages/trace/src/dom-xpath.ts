// A resolved document as the few DOM members the `xpath` library reads. xmldom's own nodes find their order by walking
// their siblings, which took 18 seconds for `//div` on a page of 10,000; these know theirs.

import xpath from 'xpath'

import type { DomIndex } from './dom-index.js'
import type { DomElement } from './trace-reader-types.js'

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const MATHML_NAMESPACE = 'http://www.w3.org/1998/Math/MathML'
/** Elements of an `<svg>` or a `<math>` whose content is HTML again. */
const HTML_INSIDE = new Set([
  'foreignObject',
  'desc',
  'title',
  'mi',
  'mo',
  'mn',
  'ms',
  'mtext'
])
const HTML_ENCODING = /^(text\/html|application\/xhtml\+xml)$/i
const PRECEDING = 2
const FOLLOWING = 4

class XPathNode {
  parentNode: XPathNode | null = null
  firstChild: XPathNode | null = null
  previousSibling: XPathNode | null = null
  nextSibling: XPathNode | null = null
  attributes?: XPathNode[] & { item: (at: number) => XPathNode }
  documentElement?: XPathNode
  ownerElement?: XPathNode
  ownerDocument?: XPathNode
  namespaceURI: string | null = null
  getElementById?: (id: string) => XPathNode | null
  element?: DomElement

  constructor(
    readonly nodeType: 1 | 2 | 3 | 9,
    readonly nodeName: string,
    readonly nodeValue: string | null,
    readonly order: number
  ) {}

  compareDocumentPosition(other: XPathNode): number {
    return other.order < this.order ? PRECEDING : FOLLOWING
  }
}

function append(parent: XPathNode, child: XPathNode, last?: XPathNode): void {
  child.parentNode = parent
  child.previousSibling = last ?? null
  if (last) {
    last.nextSibling = child
  } else {
    parent.firstChild = child
  }
}

/** As a browser places it: XPath's plain names find no element inside an `<svg>` or a `<math>`. */
function namespaceOf({ tag }: DomElement, parent: XPathNode): string | null {
  if (tag === 'svg') {
    return SVG_NAMESPACE
  }
  if (tag === 'math') {
    return MATHML_NAMESPACE
  }
  const isHtmlInside =
    HTML_INSIDE.has(parent.nodeName) ||
    (parent.nodeName === 'annotation-xml' &&
      HTML_ENCODING.test(parent.element?.attributes.encoding ?? ''))
  return isHtmlInside ? null : parent.namespaceURI
}

const documents = new WeakMap<DomIndex, XPathNode>()

function buildDocument(index: DomIndex): XPathNode {
  let order = 0
  const doc = new XPathNode(9, '#document', null, order++)
  const nodes = new Map<DomElement, XPathNode>()
  const elementNode = (element: DomElement, parent: XPathNode): XPathNode => {
    const node = new XPathNode(1, element.tag, null, order++)
    nodes.set(element, node)
    node.element = element
    node.ownerDocument = doc
    node.namespaceURI = namespaceOf(element, parent)
    const attributes = Object.entries(element.attributes).map(
      ([name, value]) => {
        const attribute = new XPathNode(2, name, value, order++)
        attribute.ownerElement = node
        attribute.ownerDocument = doc
        return attribute
      }
    )
    node.attributes = Object.assign(attributes, {
      item: (at: number) => attributes[at]!
    })
    let last: XPathNode | undefined
    for (const child of element.children) {
      const next =
        typeof child === 'string'
          ? new XPathNode(3, '#text', child, order++)
          : elementNode(child, node)
      next.ownerDocument = doc
      append(node, next, last)
      last = next
    }
    return node
  }
  doc.documentElement = elementNode(index.root, doc)
  append(doc, doc.documentElement)
  doc.getElementById = (id) => {
    const element = index.byId.get(id)?.[0]
    return (element && nodes.get(element)) ?? null
  }
  return doc
}

function documentOf(index: DomIndex): XPathNode {
  const doc = documents.get(index) ?? buildDocument(index)
  documents.set(index, doc)
  return doc
}

/** The elements `expression` selects, in document order; undefined when it selects only other things, such as attributes. Throws on an expression a browser refuses. */
export function elementsByXPath(
  index: DomIndex,
  expression: string
): DomElement[] | undefined {
  const found = xpath.parse(expression).select({
    // The library's types ask for a browser's Node; it reads only the members above.
    node: documentOf(index) as unknown as Node,
    isHtml: true,
    allowAnyNamespaceForNoPrefix: false
  }) as unknown as XPathNode[]
  const elements = found.flatMap(({ element }) => element ?? [])
  return found.length && !elements.length ? undefined : elements
}
