// Converts a serialized VNode (captured by the injected script) into a Preact
// VNode the snapshot iframe can render. Pure — no DOM or component state.

import { type ComponentChildren, type VNode, h, toChildArray } from 'preact'

import { documentBaseUrl } from '@wdio/devtools-shared'
import {
  isStylesheetLink,
  type ResourceRewriter
} from './archived-resources.js'
import { isBooleanAttribute } from './boolean-attribute.js'
import {
  isUnsafeReplayAttribute,
  isUnsafeReplayElement
} from './replay-safety.js'

interface SerializedVNode {
  type?: string
  props?: {
    children?: SerializedVNode | SerializedVNode[] | string | number
  } & Record<string, unknown>
}

type TransformInput = SerializedVNode | string | number | null

/**
 * Inline event attributes (`<button onclick="…">`) are captured as STRINGS, and
 * Preact reads any `on*` prop as a listener: it stamps its own bookkeeping
 * property onto the value, which throws `Cannot create property … on string`
 * and aborts the whole render. One such attribute anywhere in the document was
 * enough to leave the replay iframe blank with nothing logged.
 *
 * They, and every other attribute that could run script, are dropped: the
 * replay is a static reconstruction of an untrusted trace. A function value
 * (never produced by capture) is left alone so a real listener still binds.
 */
function withoutUnsafeAttributes(
  props: Record<string, unknown>
): Record<string, unknown> {
  const kept: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'function' || !isUnsafeReplayAttribute(key, value)) {
      kept[key] = value
    }
  }
  return kept
}

/**
 * A boolean attribute's state is its PRESENCE, and everything reaching here is
 * MARKUP — the anchor and every added node are serialized with `outerHTML` —
 * so a page's own `<input type="checkbox" checked>` arrives as `checked=""`.
 * Preact assigns these as properties (`name in dom`), where `''` is falsy, so
 * the box replayed unchecked while the screencast showed it ticked; `disabled`,
 * `readonly`, `selected` and the rest replayed off the same way, rendering a
 * disabled control as usable. Measured: `checked=""` → property `false`.
 *
 * Presence alone, never the value: `checked="false"` in markup is a CHECKED box
 * (the browser reads the attribute, not what it says), so this deliberately
 * does NOT share `booleanAttributeOn` with the mutation path. There "false" is
 * the collector reporting a cleared field — a signal that only exists on that
 * path, since `#handleAttributeMutation` is where those records land and they
 * never come through here.
 */
function withBooleanAttributeState(
  props: Record<string, unknown>
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(props)) {
    resolved[key] = isBooleanAttribute(key) ? true : value
  }
  return resolved
}

/** A stylesheet link, `<style>` text and style attributes, pointed at the trace's stored copies. */
function withArchivedResources(
  type: string | undefined,
  props: Record<string, unknown>,
  children: unknown[],
  rewrite: ResourceRewriter
): { props: Record<string, unknown>; children: unknown[] } {
  const next = { ...props }
  if (type === 'link' && typeof next.href === 'string') {
    const read = rewrite.href(next.href, isStylesheetLink(next.rel, next.as))
    if (read) {
      next.href = read
      // It hashes the site's file, and the copy's own references are rewritten.
      delete next.integrity
    }
  }
  if (typeof next.style === 'string') {
    next.style = rewrite.css(next.style)
  }
  const nextChildren =
    type === 'style'
      ? children.map((child) =>
          typeof child === 'string' ? rewrite.css(child) : child
        )
      : children
  return { props: next, children: nextChildren }
}

/** `rewrite` points stylesheets and fonts at the trace's copies or the live dashboard's server; without it every URL stays live. */
export function transform(
  node: TransformInput,
  rewrite?: ResourceRewriter
): VNode<{}> {
  if (typeof node !== 'object' || node === null) {
    // Plain string/number text node — return as-is for Preact to render as text.
    return node as unknown as VNode<{}>
  }

  // Every replayed node passes here, an added one included; Preact renders a null child as nothing.
  if (isUnsafeReplayElement(node.type)) {
    return null as unknown as VNode<{}>
  }
  const { children, ...rawProps } = node.props ?? {}
  const props = withBooleanAttributeState(withoutUnsafeAttributes(rawProps))
  /**
   * ToDo(Christian): fix way we collect data on added nodes in script
   */
  if (
    !node.type &&
    children &&
    typeof children === 'object' &&
    !Array.isArray(children) &&
    children.type
  ) {
    return transform(children, rewrite)
  }

  const childrenRequired = children || []
  const listed = Array.isArray(childrenRequired)
    ? childrenRequired
    : [childrenRequired]
  const resolved = rewrite
    ? withArchivedResources(node.type, props, listed, rewrite)
    : { props, children: listed }
  return h(
    node.type as string,
    resolved.props,
    ...(resolved.children as TransformInput[]).map((child) =>
      transform(child, rewrite)
    )
  ) as VNode<{}>
}

type WithChildren = { children?: ComponentChildren }

/** Puts `<base href>` first in a replayed document's head, adding a head when it has none. */
export function withBaseUrl(root: VNode<{}>, href: string): VNode<{}> {
  // Preact keeps one child, or none, as a bare value rather than an array.
  const props = root.props as WithChildren
  const children = toChildArray(props.children)
  const base = h('base', { href })
  const head = children.find(
    (child): child is VNode<WithChildren> =>
      typeof child === 'object' && child.type === 'head'
  )
  if (head) {
    head.props.children = [base, ...toChildArray(head.props.children)]
  } else {
    props.children = [h('head', {}, base), ...children]
  }
  return root
}

/** A captured document ready to render, its URLs resolved against its own `<base href>` as the trace writer resolves them. */
export function replayDocument(
  doc: TransformInput,
  pageUrl: string,
  rewriterFor: (baseUrl: string) => ResourceRewriter | undefined
): VNode<{}> {
  const base = documentBaseUrl(doc, pageUrl) ?? pageUrl
  return withBaseUrl(transform(doc, rewriterFor(base)), base)
}
