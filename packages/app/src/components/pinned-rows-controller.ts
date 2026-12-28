import type { ReactiveController, ReactiveControllerHost } from 'lit'

import { pinnedChain, type PinCandidate } from '../utils/pinned-rows.js'

export interface PinnedRowsOptions<T extends PinCandidate> {
  /** The element whose scrolling moves the tree. */
  scroller: () => HTMLElement | undefined
  /** Every collapsible row, measured now. */
  candidates: () => T[]
  key: (item: T) => string
  rowHeight: number
  maxRows: () => number
  /** Room already taken at the scroller's top by something pinned outside the tree. */
  offset?: () => number
  /** Moves focus to the item's own row, so a jump from a pinned button keeps it in the tree. */
  focus?: (item: T) => void
}

/** The nearest ancestor that scrolls, crossing shadow roots: the box a tree inside it scrolls in. */
export function scrollParent(el: Element): HTMLElement | undefined {
  let node: Node | null = el.parentNode
  while (node) {
    if (node instanceof HTMLElement) {
      const overflow = getComputedStyle(node).overflowY
      if (overflow === 'auto' || overflow === 'scroll') {
        return node
      }
    }
    node = node instanceof ShadowRoot ? node.host : (node as Node).parentNode
  }
  return undefined
}

/** Recomputed after every render too, since new rows move the ones below them. */
export class PinnedRows<T extends PinCandidate> implements ReactiveController {
  chain: T[] = []
  readonly #host: ReactiveControllerHost
  readonly #options: PinnedRowsOptions<T>
  #scroller?: HTMLElement
  #frame = 0
  #key = ''

  constructor(host: ReactiveControllerHost, options: PinnedRowsOptions<T>) {
    this.#host = host
    this.#options = options
    host.addController(this)
  }

  hostUpdated(): void {
    const scroller = this.#options.scroller()
    if (scroller !== this.#scroller) {
      this.#release()
      scroller?.addEventListener('scroll', this.#schedule, { passive: true })
      // A row folding shut moves the ones below it until it ends.
      scroller?.addEventListener('transitionend', this.#schedule)
      this.#scroller = scroller
    }
    // A list with nothing to pin, such as one test's actions, never asks for a frame.
    if (scroller || this.chain.length) {
      this.#schedule()
    }
  }

  hostDisconnected(): void {
    this.#release()
    this.#scroller = undefined
    cancelAnimationFrame(this.#frame)
    this.#frame = 0
  }

  #release(): void {
    this.#scroller?.removeEventListener('scroll', this.#schedule)
    this.#scroller?.removeEventListener('transitionend', this.#schedule)
  }

  #schedule = () => {
    if (!this.#frame) {
      this.#frame = requestAnimationFrame(this.#update)
    }
  }

  #viewTop(): number | undefined {
    return this.#scroller
      ? this.#scroller.getBoundingClientRect().top +
          (this.#options.offset?.() ?? 0)
      : undefined
  }

  #update = () => {
    this.#frame = 0
    const top = this.#viewTop()
    const chain =
      top === undefined
        ? []
        : pinnedChain(
            this.#options.candidates(),
            top,
            this.#options.rowHeight,
            this.#options.maxRows()
          )
    // Always the fresh rows: a filter can rebuild a row under the same key.
    this.chain = chain
    const key = chain.map(this.#options.key).join('\n')
    if (key !== this.#key) {
      this.#key = key
      this.#host.requestUpdate()
    }
  }

  /** Scrolls the tree so `item`'s own row sits just below the rows that will pin above it, and focuses it. */
  jump(item: T): void {
    const top = this.#viewTop()
    const key = this.#options.key(item)
    // Its ancestors pin above it, folded into at most every slot but the last.
    const slot = Math.min(
      this.chain.findIndex((pinned) => this.#options.key(pinned) === key),
      this.#options.maxRows() - 1
    )
    const now = this.#options
      .candidates()
      .find((candidate) => this.#options.key(candidate) === key)
    if (!this.#scroller || top === undefined || !now) {
      return
    }
    this.#scroller.scrollBy({
      top: now.rowTop - (top + Math.max(slot, 0) * this.#options.rowHeight)
    })
    this.#options.focus?.(now)
  }
}
