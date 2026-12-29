import scrollbarStyles from '../../core/scrollbars.css?inline'
import { isRemovedText, removedTextIndex } from '@wdio/devtools-shared'
import { render } from 'preact'
import type { SimplifiedVNode } from '@wdio/devtools-script/types'
// Type-only: the collector owns the characterData wire shape (parent ref + child index), so the replay reads it from
// the same declaration that produces it.
import type { TextMutation } from '@wdio/devtools-script/mutations.js'

import { archivedResources } from './archived-resources.js'
import { booleanAttributeOn, isBooleanAttribute } from './boolean-attribute.js'
import { isUnsafeReplayAttribute } from './replay-safety.js'
import { replayDocument, transform } from './vnode-transform.js'

/**
 * A recorded document anchor: a childList of one added node with no target. The collector stamps the page URL on it,
 * but the URL is optional here so an anchor without one still rebuilds the page; an ordinary childList always names
 * the parent it changed.
 */
export function isDocumentRoot(mutation: TraceMutation): boolean {
  return (
    mutation.type === 'childList' &&
    mutation.addedNodes.length === 1 &&
    !mutation.target
  )
}

/** Index of the last document anchor at or before `index`, where a replay up to `index` has to start; 0 when none. */
export function documentRootIndex(
  mutations: readonly TraceMutation[],
  index: number
): number {
  for (let i = Math.min(index, mutations.length - 1); i >= 0; i--) {
    if (isDocumentRoot(mutations[i])) {
      return i
    }
  }
  return 0
}

/**
 * Applies `mutations[from..to]` in order; one that fails is logged and the rest still apply. Resolves to the URL of
 * the last document anchor among them that carries one, which the address bar then shows.
 */
export async function replayMutations(
  mutations: readonly TraceMutation[],
  from: number,
  to: number,
  apply: (mutation: TraceMutation) => Promise<void>
): Promise<string | undefined> {
  let url: string | undefined
  for (let i = from; i <= to; i++) {
    const mutation = mutations[i]
    if (isDocumentRoot(mutation) && mutation.url) {
      url = mutation.url
    }
    await apply(mutation).catch((error: unknown) =>
      console.warn('Failed to render mutation', error)
    )
  }
  return url
}

/** A characterData mutation the collector could address. Older traces (and any
 *  producer that only sets `target`) carry no `childIndex`, and there is no
 *  child to patch without one — patching the parent instead would delete its
 *  element children. */
function isAddressedText(mutation: TraceMutation): mutation is TextMutation {
  return (
    typeof mutation.target === 'string' &&
    typeof mutation.childIndex === 'number'
  )
}

const textChildren = (el: Node) =>
  Array.from(el.childNodes).filter(
    (node): node is Text => node.nodeType === Node.TEXT_NODE
  )

/** What the replay needs from the player that hosts it. */
export interface ReplayHost {
  /** The replay iframe's document, once it exists. */
  document(): Document | undefined
  /** The page URL to resolve an anchor without its own against. */
  pageUrl(): string
  /** A new document was rendered: the player re-fits it to the pane. */
  rendered(): void
}

/** Rebuilds a recorded page in the player's iframe from the collector's mutation records, one record at a time. */
export class MutationReplay {
  #vdom = document.createDocumentFragment()
  /** Fields a field-state record has written the `value` PROPERTY of, which is
   *  what separates a dirty replayed field from a pristine one. Weak, and every
   *  replay rebuilds the document, so entries die with the elements they key. */
  #fieldStateApplied = new WeakSet<HTMLElement>()
  readonly #host: ReplayHost

  constructor(host: ReplayHost) {
    this.#host = host
  }

  /** Starts a rebuild from a document anchor. */
  reset() {
    this.#vdom = document.createDocumentFragment()
  }

  #renderNewDocument(doc: SimplifiedVNode, baseUrl: string) {
    render(
      replayDocument(doc, baseUrl, (base) =>
        archivedResources.rewriterFor(base)
      ),
      this.#vdom
    )
  }

  #renderVdom() {
    const doc = this.#host.document()
    const docEl = doc?.documentElement
    if (!doc || !docEl) {
      return
    }

    /**
     * remove script tags from application as we are only interested in the static
     * representation of the page
     */
    ;[...this.#vdom.querySelectorAll('script')].forEach((el) => el.remove())

    // importNode into the iframe's document before replaceChild so adoption
    // happens node-by-node in one document: a cross-document graft makes
    // Chromium silently drop body's first element child (the leading flash row).
    const html = this.#vdom.firstElementChild
    if (!html) {
      return
    }
    doc.replaceChild(doc.importNode(html, true), docEl)

    // Player chrome, not captured content: the replayed page's own scrollbars
    // get the app's styling, so they read as part of the mock browser window.
    const scrollbarSheet = doc.createElement('style')
    scrollbarSheet.textContent = scrollbarStyles
    doc.head?.appendChild(scrollbarSheet)

    this.#host.rendered()
  }

  /** Applies one recorded mutation to the replayed page. */
  apply(mutation: TraceMutation) {
    if (mutation.type === 'attributes') {
      return this.#handleAttributeMutation(mutation)
    }
    if (mutation.type === 'childList') {
      return this.#handleChildListMutation(mutation)
    }
    if (mutation.type === 'characterData') {
      return this.#handleCharacterDataMutation(mutation)
    }
  }

  #handleCharacterDataMutation(mutation: TraceMutation) {
    if (!isAddressedText(mutation)) {
      return
    }
    const el = this.query(mutation.target)
    if (!el) {
      return
    }
    // Patch the addressed node's data only. Assigning `textContent` on the
    // parent would replace ALL of its children — the element ones included.
    const node = this.#textNodeAt(el, mutation)
    if (!node) {
      return
    }
    node.data = archivedResources.textValue(el, mutation.newTextContent || '')
  }

  /** The Text node a characterData mutation addressed. `childIndex` counts the
   *  CAPTURED parent's childNodes, and the replayed parent can hold fewer (the
   *  player strips the page's `<script>` children), so an index that no longer
   *  lands on a text node falls back to the parent's only one — and to nothing
   *  when several make that ambiguous. */
  #textNodeAt(el: HTMLElement, mutation: TextMutation): Text | undefined {
    const addressed = el.childNodes[mutation.childIndex]
    if (addressed?.nodeType === Node.TEXT_NODE) {
      return addressed as Text
    }
    const texts = textChildren(el)
    return texts.length === 1 ? texts[0] : undefined
  }

  #handleAttributeMutation(mutation: TraceMutation) {
    const name = mutation.attributeName
    if (!name) {
      return
    }

    const el = this.query(mutation.target!)
    if (!el) {
      return
    }

    if (isBooleanAttribute(name)) {
      this.#applyBooleanAttribute(
        el,
        name,
        booleanAttributeOn(name, mutation.attributeValue)
      )
      return
    }

    // An absent value is the capture's removal signal (`mutations.ts` sends
    // undefined where `getAttribute` read null), and `class=""` is not `class`
    // gone: presence-based selectors and `aria-label` semantics both turn on it.
    if (mutation.attributeValue === undefined) {
      el.removeAttribute(name)
      this.#clearRemovedFieldValue(el, name)
      return
    }

    if (isUnsafeReplayAttribute(name, mutation.attributeValue)) {
      return
    }
    const value = archivedResources.attributeValue(
      el,
      name,
      mutation.attributeValue
    )
    el.setAttribute(name, value)
    // Form-field state lives on the PROPERTY, not just the attribute — mirror it
    // so a replayed input shows the captured value, including a field cleared
    // back to empty.
    if (name === 'value' && 'value' in el) {
      ;(el as HTMLInputElement).value = value
      this.#fieldStateApplied.add(el)
    }
  }

  /** A pristine field's text IS its `value` attribute, so removing the attribute
   *  empties the field — but the property stops tracking it once assigned, and
   *  the snapshot render assigns it. Mirroring the clear restores that coupling,
   *  EXCEPT where a field-state record already set the property: the captured
   *  field was dirty then, and a dirty field keeps its text when the attribute
   *  goes. Only the collector's per-edit records carry that text, so clearing
   *  there would lose what the user actually typed. */
  #clearRemovedFieldValue(el: HTMLElement, name: string) {
    if (name !== 'value' || !('value' in el)) {
      return
    }
    if (this.#fieldStateApplied.has(el)) {
      return
    }
    ;(el as HTMLInputElement).value = ''
  }

  /** Presence IS the state of a boolean attribute, so the captured state is
   *  toggled rather than written — the markup a re-serialization reads then says
   *  what the replayed page shows. `checked` is mirrored onto the property as
   *  well because checkedness stops tracking the attribute once anything sets it
   *  (the captured page's fields arrive as preact property writes); every other
   *  boolean attribute reflects its property, so the toggle moves both. */
  #applyBooleanAttribute(el: HTMLElement, name: string, on: boolean) {
    el.toggleAttribute(name, on)
    if (name === 'checked' && 'checked' in el) {
      ;(el as HTMLInputElement).checked = on
    }
  }

  #handleChildListMutation(mutation: TraceMutation) {
    if (isDocumentRoot(mutation)) {
      // The anchor's own URL first: the page URL the host resolved can lag the metadata that arrives after it.
      const baseUrl = mutation.url || this.#host.pageUrl()
      this.#renderNewDocument(
        mutation.addedNodes[0] as SimplifiedVNode,
        baseUrl
      )
      return this.#renderVdom()
    }

    const el = this.query(mutation.target!)
    if (!el) {
      return
    }

    // Before the insertions: a removed TEXT node is matched positionally (see
    // #removeChildren), so a text node added here would be a candidate for it
    // and `el.textContent = 'new'` would replay as the old text plus the new.
    this.#removeChildren(el, mutation)

    // Insert added nodes at their captured position via a detached holder.
    // render(vnode, el) can't append — Preact treats `el` as its render root and
    // reconciles its children, replacing el's first child instead of inserting
    // (which would wipe a real sibling, e.g. body's flash banner).
    const nextRef = mutation.nextSibling
    const candidate = nextRef ? this.query(nextRef, el) : undefined
    const before = candidate?.parentNode === el ? candidate : null
    mutation.addedNodes.forEach((node) => {
      if (typeof node === 'string') {
        const text = archivedResources.textValue(el, node)
        el.insertBefore(document.createTextNode(text), before)
      } else {
        const holder = el.ownerDocument.createElement('div')
        render(transform(node, archivedResources.rewriterForNode(el)), holder)
        while (holder.firstChild) {
          el.insertBefore(holder.firstChild, before)
        }
      }
    })
  }

  /** Drop what a childList mutation removed. An element is found by its ref; a
   *  removed text or comment has none, so each drops one text child, in the
   *  order the collector reported them. */
  #removeChildren(el: HTMLElement, mutation: TraceMutation) {
    const texts = textChildren(el)
    mutation.removedNodes.forEach((ref) => {
      if (isRemovedText(ref)) {
        const at = removedTextIndex(
          texts.map((text) => text.data),
          ref
        )
        if (at !== -1) {
          texts.splice(at, 1)[0].remove()
        }
        return
      }
      this.query(ref, el)?.remove()
    })
  }

  /** The replayed element a capture ref names, within `el` or the whole page. */
  query(ref: string, el?: HTMLElement) {
    const rootElement = el || this.#host.document()
    if (!rootElement) {
      return
    }
    return rootElement.querySelector(`*[data-wdio-ref="${ref}"]`) as HTMLElement
  }
}
