import type { DevtoolsBrowser } from './snapshot.js'
import { pageStyled } from './page-styled.js'
import { fade } from '../../utils/motion.js'

/** A page without its styles tells more than the one before it does, after this long. */
const PATIENCE_MS = 800

/** Two frames take turns: the next page is drawn under the one on screen, which fades out once that has its styles. */
export class PageTurns {
  readonly #host: DevtoolsBrowser
  #waiting = false
  #round = 0
  /** The round whose page was drawn, and is waited for. */
  #seen?: number
  /** The other frame is on its way. */
  turning = false
  /** The frame, 0 or 1, that is drawn into. */
  frame = 0
  /** The other frame still lies on it, with the page before. */
  covered = false

  constructor(host: DevtoolsBrowser) {
    this.#host = host
  }

  /** The next page goes to the other frame, but for one that takes the place of a page not seen yet. */
  async turn(): Promise<void> {
    if (this.#waiting) {
      return
    }
    const before = this.#host.iframe
    this.#round++
    this.#waiting = this.covered = this.turning = true
    this.frame = 1 - this.frame
    this.#host.requestUpdate()
    await this.#host.updateComplete
    this.turning = false
    const { iframe } = this.#host
    // It may still be fading out, from the turn before.
    iframe?.getAnimations().forEach((animation) => animation.cancel())
    if (before && iframe) {
      iframe.style.cssText = before.style.cssText
    }
  }

  /** The next page was drawn. */
  async drawn(): Promise<void> {
    const round = this.#round
    if (!this.#waiting || this.#seen === round) {
      return
    }
    this.#seen = round
    await pageStyled(this.#host, PATIENCE_MS)
    if (round !== this.#round || !this.#waiting) {
      return
    }
    this.#waiting = false
    await fade(this.#host.shadowRoot?.querySelector('iframe.before'))
    if (round === this.#round) {
      this.covered = false
      this.#host.requestUpdate()
    }
  }

  /** No page is on screen. */
  end(): void {
    this.#round++
    this.#waiting = this.covered = false
  }
}
