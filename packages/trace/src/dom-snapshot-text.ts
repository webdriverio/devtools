// A resolved document as the accessibility text our captures carry, with the names and locators the page-side walk
// (`accessibilityTreeScript` in shared) gives its nodes.

import {
  ACCESSIBILITY_WALK_MAX_DEPTH,
  ACCESSIBLE_NAME_MAX_CHARS,
  CONTAINER_ROLES,
  INTERACTIVE_ROLES,
  type AccessibilityNode
} from '@wdio/devtools-shared'

import { serializeWebSnapshot } from './a11y-snapshot.js'
import {
  closestTag,
  collapsedText,
  indexDom,
  MAX_TEXT_CHARS,
  type DomIndex
} from './dom-index.js'
import { domLocator } from './dom-locator.js'
import { isRendered, roleOf } from './dom-roles.js'
import type { DomElement } from './trace-reader-types.js'

/** Bounds the tree's lines, and the serializer's backward scans over them, for a page of many controls. */
const MAX_TREE_NODES = 5000
const CUT_NOTE =
  'The page was cut here: the trace holds more of it than the tree shows'
const LABELLED_TAGS = ['input', 'select', 'textarea']
/** Bounds the ids an aria-labelledby reads: the page reads them all, but a name is cut at 200 characters long before. */
const MAX_LABELLEDBY_IDS = 32

const NO_STATE = {
  disabled: '',
  checked: '',
  expanded: '',
  selected: '',
  pressed: '',
  required: '',
  readonly: ''
}

// Each element's once, as the controls of one label all read it; kept per index, since a replayed page changes between two.
const labelTexts = new WeakMap<DomIndex, Map<DomElement, string>>()

/** A wrapping label's text without the controls inside it, cut at `MAX_TEXT_CHARS` as `textOf` is. */
function labelText(index: DomIndex, label: DomElement): string {
  const texts = labelTexts.get(index) ?? new Map<DomElement, string>()
  labelTexts.set(index, texts)
  let text = texts.get(label)
  if (text === undefined) {
    text = ''
    for (const child of label.children) {
      text +=
        typeof child === 'string'
          ? child
          : LABELLED_TAGS.includes(child.tag)
            ? ''
            : labelText(index, child)
      if (text.length >= MAX_TEXT_CHARS) {
        text = text.slice(0, MAX_TEXT_CHARS)
        break
      }
    }
    texts.set(label, text)
  }
  return text
}

function labelName(index: DomIndex, element: DomElement): string | null {
  const id = element.attributes.id
  const forLabel = id ? index.labelFor(id) : undefined
  if (forLabel) {
    return index.textOf(forLabel).trim()
  }
  const wrapping = closestTag(index, element, ['label'])
  return (wrapping && labelText(index, wrapping).trim()) || null
}

/** The texts of the elements `ids` names joined by spaces, built only to the name's length. */
function labelledByName(index: DomIndex, ids: string): string {
  let name = ''
  for (const id of ids.split(/\s+/, MAX_LABELLEDBY_IDS)) {
    const ref = index.byId.get(id)?.[0]
    const text = ref ? index.textOf(ref).trim() : ''
    if (text) {
      name += `${name ? ' ' : ''}${text.slice(0, ACCESSIBLE_NAME_MAX_CHARS)}`
      if (name.length >= ACCESSIBLE_NAME_MAX_CHARS) {
        break
      }
    }
  }
  return name.slice(0, ACCESSIBLE_NAME_MAX_CHARS)
}

/** The name an attribute or label gives; null when none applied, which an empty alt does not. */
function explicitName(index: DomIndex, element: DomElement): string | null {
  const { tag, attributes } = element
  if (attributes['aria-label']) {
    return attributes['aria-label'].trim()
  }
  const labelledBy = labelledByName(index, attributes['aria-labelledby'] ?? '')
  if (labelledBy) {
    return labelledBy
  }
  const imageLike =
    tag === 'img' || (tag === 'input' && attributes.type === 'image')
  if (imageLike && attributes.alt !== undefined) {
    return attributes.alt.trim()
  }
  const labelled = LABELLED_TAGS.includes(tag)
    ? labelName(index, element)
    : null
  if (labelled !== null) {
    return labelled
  }
  // A blank value still names the element: the page script tests the raw attribute.
  const fallback = attributes.placeholder || attributes.title
  return fallback ? fallback.trim() : null
}

function firstImage(element: DomElement): DomElement | undefined {
  for (const child of element.children) {
    const found =
      typeof child === 'string'
        ? undefined
        : child.tag === 'img'
          ? child
          : firstImage(child)
    if (found) {
      return found
    }
  }
  return undefined
}

function fullName(index: DomIndex, element: DomElement, role: string): string {
  const explicit = explicitName(index, element)
  if (explicit !== null) {
    return explicit
  }
  const imageAlt = firstImage(element)?.attributes.alt?.trim()
  if (imageAlt) {
    return imageAlt
  }
  return CONTAINER_ROLES.includes(role)
    ? ''
    : collapsedText(index.textOf(element))
}

// Every name is cut, labels and attributes included: a zip can give thousands of lines a label of 64K characters each.
function accessibleName(
  index: DomIndex,
  element: DomElement,
  role: string
): string {
  return fullName(index, element, role).slice(0, ACCESSIBLE_NAME_MAX_CHARS)
}

function headingLevel({ tag, attributes }: DomElement): number | string {
  const level = /^h([1-6])$/.exec(tag)?.[1] ?? attributes['aria-level']
  return level ? Number.parseInt(level, 10) : ''
}

function accessibilityNodes(
  index: DomIndex,
  body: DomElement
): AccessibilityNode[] {
  const nodes: AccessibilityNode[] = []
  const walk = (element: DomElement, depth: number): void => {
    if (
      depth > ACCESSIBILITY_WALK_MAX_DEPTH ||
      nodes.length >= MAX_TREE_NODES ||
      !isRendered(element)
    ) {
      return
    }
    const role = roleOf(index, element)
    if (role) {
      // Only a control's or a heading's line shows a locator, and finding one scans the document.
      const located = role === 'heading' || INTERACTIVE_ROLES.has(role)
      nodes.push({
        role,
        name: accessibleName(index, element, role),
        selector: located ? domLocator(index, element) : '',
        depth,
        level: headingLevel(element),
        ...NO_STATE
      })
    }
    for (const child of element.children) {
      if (typeof child !== 'string') {
        walk(child, depth + 1)
      }
    }
  }
  for (const child of body.children) {
    if (typeof child !== 'string') {
      walk(child, 0)
    }
  }
  return nodes
}

function cutNote(): AccessibilityNode {
  return {
    role: 'statictext',
    name: CUT_NOTE,
    selector: '',
    depth: 0,
    level: '',
    ...NO_STATE
  }
}

/** The document's accessibility text, headed by its title and `url`, ending with a note when the page was `truncated` or holds more nodes than the tree shows. */
export function domSnapshotText(
  doc: DomElement,
  url?: string,
  truncated = false
): string {
  const index = indexDom(doc)
  const body = index.byTag.get('body')?.[0]
  const title = index.byTag.get('title')?.[0]
  const nodes = body ? accessibilityNodes(index, body) : []
  if (truncated || nodes.length >= MAX_TREE_NODES) {
    nodes.push(cutNote())
  }
  return serializeWebSnapshot(
    nodes,
    {
      url: url && collapsedText(url),
      title: title && collapsedText(index.textOf(title))
    },
    { locateHeadings: true }
  )
}

/** The text of a page left out altogether: its `url` and the note saying it was cut. */
export function cutSnapshotText(url?: string): string {
  return serializeWebSnapshot([cutNote()], { url: url && collapsedText(url) })
}
