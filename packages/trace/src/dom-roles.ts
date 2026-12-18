// The implicit ARIA role the page-side accessibility walk (`accessibilityTreeScript` in shared) gives an element, read
// from its markup alone; with no layout known, only what markup hides counts as unrendered.

import { INPUT_TYPE_ROLES, TAG_ROLES } from '@wdio/devtools-shared'

import { closestTag, type DomIndex } from './dom-index.js'
import type { DomElement } from './trace-reader-types.js'

const UNRENDERED_TAGS = new Set([
  'head',
  'script',
  'style',
  'noscript',
  'template'
])
const SECTIONING_TAGS = ['article', 'aside', 'main', 'nav', 'section']

// Maps, so a tag or type a zip names such as `constructor` reads no inherited property.
const INPUT_TYPE_ROLE_MAP = new Map(Object.entries(INPUT_TYPE_ROLES))
const TAG_ROLE_MAP = new Map(Object.entries(TAG_ROLES))

/** Whether the markup leaves the element in the page: not a non-rendered tag, `hidden`, a hidden input or styled out inline. */
export function isRendered({ tag, attributes }: DomElement): boolean {
  const style = (attributes.style ?? '').replace(/\s+/g, '').toLowerCase()
  return (
    !UNRENDERED_TAGS.has(tag) &&
    attributes.hidden === undefined &&
    !(tag === 'input' && attributes.type?.toLowerCase() === 'hidden') &&
    !/(^|;)(display:none|visibility:hidden)/.test(style)
  )
}

/** The role of a tag whose role depends on its attributes or place, undefined for any other tag. */
function contextualRole(
  index: DomIndex,
  element: DomElement
): string | null | undefined {
  const { tag, attributes } = element
  switch (tag) {
    case 'a':
      return attributes.href !== undefined ? 'link' : null
    case 'input':
      return (
        INPUT_TYPE_ROLE_MAP.get((attributes.type ?? 'text').toLowerCase()) ??
        'textbox'
      )
    case 'header':
    case 'footer':
      if (closestTag(index, element, SECTIONING_TAGS)) {
        return null
      }
      return tag === 'header' ? 'banner' : 'contentinfo'
    case 'section':
      return attributes['aria-label'] !== undefined ||
        attributes['aria-labelledby'] !== undefined
        ? 'region'
        : null
  }
  return TAG_ROLE_MAP.get(tag)
}

export function roleOf(index: DomIndex, element: DomElement): string | null {
  const { attributes } = element
  if (attributes.role) {
    return attributes.role.split(' ')[0]!
  }
  const role = contextualRole(index, element)
  if (role !== undefined) {
    return role
  }
  if (
    attributes.contenteditable === '' ||
    attributes.contenteditable === 'true'
  ) {
    return 'textbox'
  }
  if (Number.parseInt(attributes.tabindex ?? '-1', 10) >= 0) {
    return 'generic'
  }
  const hasOwnText = element.children.some(
    (child) => typeof child === 'string' && child.trim()
  )
  return hasOwnText ? 'statictext' : null
}
