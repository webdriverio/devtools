import type { DevtoolsBrowser } from './snapshot.js'
import { pageStyled } from './page-styled.js'

/** A page without its styles tells more than its skeleton does, after this long. */
const SKELETON_PATIENCE_MS = 800
/** With a screenshot of the page in its place, its styles can take their time. */
const PICTURE_PATIENCE_MS = 4000

/** Says when the skeleton over the page can hand over to it: once a first picture of it can be seen, never while it is still being drawn. */
export class PageHandoff {
  readonly #host: DevtoolsBrowser
  #waiting = false
  #round = 0
  /** Something of the page can be seen. */
  there = false
  /** The replayed page has its styles, so no screenshot has to stand in for it. */
  styled = false

  constructor(host: DevtoolsBrowser) {
    this.#host = host
  }

  /** Nothing of the page is on screen, so the next one is waited for anew. */
  restart(): void {
    this.#round++
    this.#waiting = false
    this.there = this.styled = false
  }

  /** The replay was drawn: it can be seen once its stylesheets are there. */
  async drawn(): Promise<void> {
    if (this.styled || this.#waiting) {
      return
    }
    this.#waiting = true
    const round = this.#round
    const styled = await pageStyled(this.#host, SKELETON_PATIENCE_MS)
    if (round === this.#round && !styled) {
      this.seen()
      await pageStyled(this.#host, PICTURE_PATIENCE_MS)
    }
    if (round === this.#round) {
      this.#waiting = false
      this.there = this.styled = true
      this.#host.requestUpdate()
    }
  }

  /** A picture of the page was loaded. */
  seen = (): void => {
    if (!this.there) {
      this.there = true
      this.#host.requestUpdate()
    }
  }
}
