import { MAX_ORDER_EFFECTS, orderDomHash } from '@wdio/devtools-shared'

import { REF_ATTR } from '../utils.js'

const changesPage = (record: MutationRecord) =>
  record.attributeName !== REF_ATTR

/**
 * What a strict replay compares at each recorded event: what the page looks like (a hash of its DOM, taken again only
 * once the DOM has changed) and what the page did since the event before (requests made, timers and frames asked for
 * or cleared). Kept while `recordOrder` is on, in a recorded run and in its replay alike, so both are measured the same
 * way at the same points.
 */
export class PageFootprint {
  #effects: string[] = []
  #more = 0
  #hash: string | undefined
  #changed = true
  #observer: MutationObserver | undefined

  /** Notes something the page did; past `MAX_ORDER_EFFECTS` only their count is kept. */
  did(effect: string): void {
    if (this.#effects.length < MAX_ORDER_EFFECTS) {
      this.#effects.push(effect)
    } else {
      this.#more++
    }
  }

  /** What the page did since the last call; undefined when it did nothing. */
  takeEffects(): string[] | undefined {
    if (this.#more > 0) {
      this.#effects.push(`and ${this.#more} more`)
    }
    const taken = this.#effects
    this.#effects = []
    this.#more = 0
    return taken.length > 0 ? taken : undefined
  }

  /** The hash of the page's DOM now (`orderDomHash`); undefined before the document has a root. */
  dom(): string | undefined {
    const root = document.documentElement
    if (!root) {
      return undefined
    }
    this.#watch()
    // Records not yet delivered to the observer's callback: a change made in this very task.
    if (this.#observer?.takeRecords().some(changesPage)) {
      this.#changed = true
    }
    if (this.#changed || this.#hash === undefined) {
      this.#hash = orderDomHash(root.outerHTML, REF_ATTR)
      this.#changed = false
    }
    return this.#hash
  }

  #watch(): void {
    if (this.#observer) {
      return
    }
    if (typeof MutationObserver !== 'function') {
      // Nothing tells it when the page changed, so it is hashed every time.
      this.#changed = true
      return
    }
    this.#observer = new MutationObserver((records) => {
      if (records.some(changesPage)) {
        this.#changed = true
      }
    })
    this.#observer.observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true
    })
  }
}
