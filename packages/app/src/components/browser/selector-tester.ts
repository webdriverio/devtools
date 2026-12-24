import { Element } from '@core/element'
import { html, type PropertyValues } from 'lit'
import { customElement, property, query, state } from 'lit/decorators.js'
import type { TestRunnerId } from '@wdio/devtools-shared'

import '../copy-button.js'
import {
  clearPickAim,
  clearTriedMatches,
  drawPickAim,
  drawTriedMatches,
  PLAYER_MARK_SELECTOR
} from './element-overlay.js'
import { pickedElement, pickedLocator } from './picked-locator.js'
import { matchSelector, type SelectorMatch } from './selector-match.js'
import { selectorTesterStyles } from './selector-tester-styles.js'

import '~icons/mdi/close.js'

const COMPONENT = 'wdio-devtools-selector-tester'

const visible = (el: globalThis.Element): boolean => {
  const { width, height } = el.getBoundingClientRect()
  return width > 0 && height > 0
}

function verdict(match: SelectorMatch): { text: string; tone: string } {
  if ('problem' in match) {
    return { text: match.problem, tone: '' }
  }
  const { elements } = match
  const [first] = elements
  if (!first) {
    return { text: 'No match in the replayed page', tone: 'none' }
  }
  const hidden = visible(first) ? '' : ', not visible'
  return elements.length === 1
    ? { text: `1 match${hidden}`, tone: 'one' }
    : {
        text: `${elements.length} matches${hidden}`,
        tone: ''
      }
}

/** Tries a selector on the replayed page as it is typed, and reads one off an element picked there. */
@customElement(COMPONENT)
/** `selector` is dispatched when it changes, for whoever mounts the bar again after a recording. */
export class DevtoolsSelectorTester extends Element {
  /** The replayed page's document, which a new step can replace. */
  @property({ attribute: false })
  page: () => Document | null | undefined = () => undefined

  @property({ type: String })
  selector = ''

  @property({ attribute: false })
  runner?: TestRunnerId

  @state()
  private match?: SelectorMatch

  /** Whether the next click on the page picks an element; `picking` is dispatched when it changes. */
  @property({ type: Boolean })
  picking = false

  /** The locator of the element under the pointer, while picking. */
  @state()
  private aimed = ''

  @query('input')
  private input?: HTMLInputElement

  #pickingIn?: Document
  #aimedAt?: globalThis.Element

  static styles = [...Element.styles, selectorTesterStyles]

  /** For whoever opens the bar: it is mounted again with each new recording, which must not take the focus. */
  async focusInput(): Promise<void> {
    await this.updateComplete
    this.input?.focus()
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('selector')) {
      this.#try(true)
    }
  }

  protected updated(changed: PropertyValues<this>): void {
    if (changed.has('picking')) {
      this.dispatchEvent(new Event('picking'))
    }
    if (changed.has('selector')) {
      this.dispatchEvent(new Event('selector'))
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    this.#stopPicking()
    clearTriedMatches(this.page())
  }

  /** Asks the page again, once it shows another step or was laid out anew. */
  refresh(): void {
    this.#try(false)
    if (this.picking && this.#pickingIn !== this.page()) {
      this.#startPicking()
    }
  }

  #try(reveal: boolean): void {
    const doc = this.page()
    clearTriedMatches(doc)
    if (!doc || !this.selector.trim()) {
      this.match = undefined
      return
    }
    this.match = matchSelector(doc, this.selector, this.runner)
    if ('elements' in this.match) {
      if (reveal) {
        this.match.elements[0]?.scrollIntoView({
          block: 'nearest',
          inline: 'nearest'
        })
      }
      drawTriedMatches(doc, this.match.elements)
    }
  }

  #onInput = (event: Event): void => {
    this.selector = (event.target as HTMLInputElement).value
  }

  togglePicking(): void {
    if (this.picking) {
      this.#stopPicking()
    } else {
      this.#startPicking()
    }
  }

  #startPicking(): void {
    this.#stopPicking()
    this.#pickingIn = this.page() ?? undefined
    this.#pickingIn?.addEventListener('click', this.#onPick, true)
    this.#pickingIn?.addEventListener('mousemove', this.#onAim, true)
    this.#pickingIn?.documentElement?.style.setProperty('cursor', 'crosshair')
    this.picking = this.#pickingIn !== undefined
  }

  #stopPicking(): void {
    this.#pickingIn?.removeEventListener('click', this.#onPick, true)
    this.#pickingIn?.removeEventListener('mousemove', this.#onAim, true)
    this.#pickingIn?.documentElement?.style.removeProperty('cursor')
    clearPickAim(this.#pickingIn)
    this.#pickingIn = undefined
    this.#aimedAt = undefined
    this.aimed = ''
    this.picking = false
  }

  /** The element under the pointer, below any box the player drew over it. */
  #under({ clientX, clientY }: MouseEvent): globalThis.Element | undefined {
    const at = this.#pickingIn
      ?.elementsFromPoint(clientX, clientY)
      .find((el) => !el.closest(PLAYER_MARK_SELECTOR))
    return at && pickedElement(at)
  }

  #onAim = (event: MouseEvent): void => {
    const target = this.#under(event)
    if (!target || target === this.#aimedAt || !this.#pickingIn) {
      return
    }
    this.#aimedAt = target
    this.aimed = pickedLocator(target, this.runner)
    drawPickAim(this.#pickingIn, target, this.aimed)
  }

  #onPick = (event: MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    const target = this.#under(event)
    this.#stopPicking()
    if (target) {
      this.selector = pickedLocator(target, this.runner)
    }
  }

  #close = (): void => {
    this.dispatchEvent(new Event('close'))
  }

  #onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') {
      return
    }
    event.stopPropagation()
    if (this.picking) {
      this.#stopPicking()
    } else {
      this.#close()
    }
  }

  render() {
    const { text, tone } = this.match
      ? verdict(this.match)
      : { text: '', tone: '' }
    return html`<form
      @submit="${(event: Event) => event.preventDefault()}"
      @keydown="${this.#onKeydown}"
    >
      <input
        type="text"
        aria-label="Try a selector on this page"
        placeholder="Try a selector on this page"
        spellcheck="false"
        autocomplete="off"
        .value="${this.selector}"
        @input="${this.#onInput}"
      />
      <output class="${tone}" title="${text}"
        >${
          this.picking ? this.aimed || 'Click an element on the page' : text
        }</output
      >
      <wdio-devtools-copy-button
        .text="${this.selector}"
        label="Copy the selector"
      ></wdio-devtools-copy-button>
      <button
        type="button"
        aria-label="Close the selector bar"
        @click="${this.#close}"
      >
        <icon-mdi-close aria-hidden="true"></icon-mdi-close>
      </button>
    </form>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: DevtoolsSelectorTester
  }
}
