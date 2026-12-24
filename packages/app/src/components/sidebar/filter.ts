import { Element } from '@core/element'
import { html, css } from 'lit'
import { customElement, query } from 'lit/decorators.js'

import { KBD } from '../../controller/keyboard.js'
import '~icons/mdi/magnify.js'
import { filterSkin } from '../studio/skins/tree.js'

@customElement('wdio-devtools-sidebar-filter')
export class DevtoolsSidebarFilter extends Element {
  #filterQuery = ''

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: block;
        width: 100%;
        font-size: 12px;
      }

      .field {
        display: flex;
        align-items: center;
        gap: 0.4rem;
        height: 2rem;
        padding: 0 0.6rem;
        border-radius: 10px;
        background: var(--raised);
        box-shadow: inset 0 0 0 1px transparent;
        transition: box-shadow 0.15s;
      }
      .field:focus-within {
        box-shadow: inset 0 0 0 1px var(--accent);
      }
      .field icon-mdi-magnify {
        flex: none;
        width: 1rem;
        height: 1rem;
        display: block;
        color: var(--vscode-descriptionForeground);
      }
      .field input {
        flex: 1;
        min-width: 0;
        height: 100%;
        border: none;
        background: none;
        color: var(--vscode-input-foreground);
        outline: none;
      }
      .field input::placeholder {
        color: var(--vscode-descriptionForeground);
        opacity: 1;
      }
      /* Seen in contrast themes only, which drop the ring. */
      .field:focus-within {
        outline: 2px solid transparent;
      }
    `,
    filterSkin
  ]

  @query('input[name="filter"]')
  queryInput?: HTMLInputElement

  #onFocusFilter = () => this.queryInput?.focus()

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener(KBD.focusFilter, this.#onFocusFilter)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener(KBD.focusFilter, this.#onFocusFilter)
  }

  #updateQuery() {
    if (!this.queryInput) {
      return
    }
    this.#filterQuery = this.queryInput.value
    this.#emitState()
  }

  #emitState() {
    window.dispatchEvent(
      new CustomEvent('app-test-filter', {
        bubbles: true,
        composed: true,
        detail: this
      })
    )
  }

  get filterQuery() {
    return this.#filterQuery
  }

  render() {
    return html`
      <div class="field">
        <icon-mdi-magnify></icon-mdi-magnify>
        <input
          type="text"
          name="filter"
          aria-label="Filter the tests"
          placeholder="Filter (e.g. text, @tag)"
          @keyup="${this.#updateQuery.bind(this)}"
        />
      </div>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wdio-devtools-sidebar-filter': DevtoolsSidebarFilter
  }
}
