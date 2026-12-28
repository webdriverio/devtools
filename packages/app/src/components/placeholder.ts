import { Element } from '@core/element'
import { html, nothing, type TemplateResult } from 'lit'
import { customElement, property } from 'lit/decorators.js'

import { placeholderStyles, waitingLight } from './placeholder-styles.js'
import { emptySkin } from './studio/skins/panels.js'

/** Widths of the list's rows, uneven as real ones are. */
const LIST_ROW_WIDTHS = [100, 82, 64, 90, 58, 76, 70, 88]

/** Panels named in the rail. */
const RAIL_NAMES = [0, 1, 2, 3, 4, 5]

/** What a page mostly is: its bar, a heading, a line, a form's fields and its button. */
const PAGE_PARTS = ['bar', 'heading', 'line', 'field', 'field', 'button']

/** Panel filler in one of two modes: a loading skeleton while data is still on
 *  its way, or — once a caller supplies `heading`/`description` — an empty state
 *  that says why the panel has nothing to show. `heading` rather than `title` so
 *  the copy doesn't double as a native tooltip on the host.
 *
 *  A skeleton hands over to what it stood for: with `over` it lies on the
 *  content, and `done` uncovers that from the top once it is there. */
@customElement('wdio-devtools-placeholder')
export class DevtoolsPlaceholder extends Element {
  /** Empty-state glyph, in the same spirit as the panels' own `.empty-state`
   *  blocks (console's `📋`, errors' `✓`). */
  @property({ type: String })
  icon?: string

  @property({ type: String })
  heading?: string

  @property({ type: String })
  description?: string

  /** Draws the skeleton as what it stands in for: a whole view, or one page of the tested app. Rows of a list without it. */
  @property({ type: String })
  layout?: 'studio' | 'page'

  /** Lies on the content it stands in for, in a parent that is positioned. */
  @property({ type: Boolean, reflect: true })
  over = false

  /** The content is there: hands over to it, and takes no room and no part in the page after. */
  @property({ type: Boolean, reflect: true })
  done = false

  /** Hands over as it is drawn, to a view that took its place already. */
  @property({ type: Boolean, reflect: true })
  leaving = false

  /** With `layout="studio"`: stands in for a live run, which has no timeline. */
  @property({ type: Boolean })
  live = false

  /** With `layout="studio"`: also draws the list left of the page. */
  @property({ type: Boolean })
  list = false

  /** With a `layout`: what opening the trace is doing now. */
  @property({ type: String })
  phase?: string

  /** With a `phase`: how far through it that is, from 0 to 1. */
  @property({ type: Number })
  share?: number

  static styles = [
    ...Element.styles,
    waitingLight,
    placeholderStyles,
    emptySkin
  ]

  /** What a view that is not there yet says about itself. */
  get #status(): string {
    return (
      this.phase ?? (this.live ? 'Connecting to the run' : 'Opening the trace')
    )
  }

  // The phase is read out as it changes; every percent of it would not stop talking.
  #words(): TemplateResult | typeof nothing {
    if (!this.phase) {
      return nothing
    }
    return html`<p>
      ${this.phase}${
        this.share === undefined
          ? nothing
          : html`<span aria-hidden="true">
              ${Math.round(this.share * 100)}%</span
            >`
      }
    </p>`
  }

  #rows(): TemplateResult {
    return html`<div class="rows" aria-hidden="true">
      ${this.#listShapes()}
    </div>`
  }

  #page(): TemplateResult {
    return html`<div class="sheet" aria-hidden="true">
      ${PAGE_PARTS.map((part) => html`<div class="shape ${part}"></div>`)}
    </div>`
  }

  #listShapes(): TemplateResult[] {
    return LIST_ROW_WIDTHS.map(
      (width) => html`<div class="shape" style="width:${width}%"></div>`
    )
  }

  #studio(): TemplateResult {
    return html`<div
      class="studio ${this.live ? 'live' : ''}"
      role="status"
      aria-label="${this.#status}"
    >
      ${
        this.list
          ? html`<div class="list">${this.#listShapes()}</div>`
          : nothing
      }
      <div class="ground">
        <div class="top"><div class="shape"></div></div>
        <div class="page">
          <div class="browser">${this.#page()}</div>
          ${this.#words()}
        </div>
        ${
          this.live
            ? html`<div class="side"></div>`
            : html`<div class="shape strip"></div>`
        }
        <div class="rail">
          ${RAIL_NAMES.map(() => html`<div class="shape"></div>`)}
        </div>
      </div>
    </div>`
  }

  render() {
    switch (this.layout) {
      case 'studio':
        return this.#studio()
      case 'page':
        return this.#page()
    }
    if (!this.heading && !this.description) {
      return this.#rows()
    }
    return html`
      <div class="empty-state">
        ${
          this.icon
            ? html`<div class="empty-state-icon">${this.icon}</div>`
            : nothing
        }
        ${
          this.heading
            ? html`<div class="empty-state-text">${this.heading}</div>`
            : nothing
        }
        ${
          this.description
            ? html`<div class="empty-state-detail">${this.description}</div>`
            : nothing
        }
      </div>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wdio-devtools-placeholder': DevtoolsPlaceholder
  }
}
