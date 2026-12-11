// The serialized DOM node the collector records (`{ type, props: { ...attributes, children } }`), read by everything that walks a captured document.

export interface VNodeLike {
  type?: unknown
  props?: Record<string, unknown> & { children?: unknown }
}

/** The node, or undefined for text and anything else that is not an object. */
export function asVNode(node: unknown): VNodeLike | undefined {
  return typeof node === 'object' && node !== null && !Array.isArray(node)
    ? (node as VNodeLike)
    : undefined
}

/** A node's children as a list: none, one, or many. */
export function childrenOf(node: VNodeLike): unknown[] {
  const children = node.props?.children
  if (children === undefined || children === null) {
    return []
  }
  return Array.isArray(children) ? children : [children]
}
