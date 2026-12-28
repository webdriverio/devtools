import { Element } from '@core/element'
import { html, css, nothing, type PropertyValues } from 'lit'
import { customElement, property } from 'lit/decorators.js'

import {
  characterKeysOn,
  SEARCH_KEY_LABEL,
  switchCharacterKeys
} from '../controller/keyboard.js'
import { shortcutsSkin } from './studio/skins/dialogs.js'

const COMPONENT = 'wdio-devtools-shortcuts'

/** Key, what it does, and the one mode that has it when it is not in both. */
const SHORTCUTS: Array<[string, string, ('player' | 'live')?]> = [
  ['Space', 'Play / pause'],
  ['← / →', 'Previous / next action'],
  ['↑ / ↓', 'Previous / next test'],
  ['Home / End', 'First / last action'],
  [', / .', 'Slower / faster'],
  ['F', 'Go to the failure'],
  ['P', 'Show or hide the panels'],
  ['T', 'Find a test', 'live'],
  [SEARCH_KEY_LABEL, 'Search this run'],
  ['?', 'Toggle this help']
]

@customElement(COMPONENT)
export class DevtoolsShortcuts extends Element {
  @property({ type: Boolean }) open = false
  @property({ type: Boolean }) playerMode = false

  static styles = [
    ...Element.styles,
    css`
      .backdrop {
        width: 100vw;
        height: 100vh;
        max-width: none;
        max-height: none;
        padding: 0;
        border: 0;
        background: rgba(0, 0, 0, 0.5);
        color: inherit;
      }
      .backdrop[open] {
        display: grid;
        place-items: center;
      }
      .backdrop[open] .panel {
        animation: sheet-in 200ms var(--ease-out);
      }
      @keyframes sheet-in {
        from {
          transform: translateY(10px) scale(0.97);
          opacity: 0;
        }
      }
      .panel {
        width: min(420px, 92vw);
        background: var(--vscode-editor-background);
        border: 1px solid var(--vscode-panel-border);
        border-radius: 12px;
        box-shadow: 0 24px 60px -20px #000;
        overflow: hidden;
      }
      header {
        display: flex;
        align-items: center;
        padding: 12px 16px;
        border-bottom: 1px solid var(--vscode-panel-border);
        font-size: 14px;
        font-weight: 600;
      }
      header .x {
        margin-left: auto;
        cursor: pointer;
        padding: 2px 7px;
        border-radius: 6px;
        color: var(--vscode-descriptionForeground);
      }
      header .x:hover {
        background: var(--vscode-toolbar-hoverBackground);
      }
      dl {
        margin: 0;
        padding: 10px 16px 16px;
        display: grid;
        grid-template-columns: auto 1fr;
        gap: 9px 18px;
        align-items: center;
      }
      label {
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 12px 16px;
        border-top: 1px solid var(--vscode-panel-border);
        font-size: 13px;
        cursor: pointer;
      }
      input {
        accent-color: var(--accent);
      }
      dt {
        text-align: right;
      }
      kbd {
        font-family: monospace;
        font-size: 11.5px;
        padding: 2px 7px;
        border: 1px solid var(--vscode-panel-border);
        border-bottom-width: 2px;
        border-radius: 6px;
        background: var(--vscode-sideBar-background);
        white-space: nowrap;
      }
      dd {
        margin: 0;
        font-size: 13px;
        color: var(--vscode-foreground);
      }
    `,
    shortcutsSkin
  ]

  // Closed before it is taken out, since only that gives the focus back to where it was.
  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('open') && !this.open) {
      this.shadowRoot?.querySelector('dialog')?.close()
    }
  }

  updated(): void {
    const dialog = this.shadowRoot?.querySelector('dialog')
    if (dialog && !dialog.open) {
      dialog.showModal()
    }
  }

  #onCharacterKeys = (event: Event) =>
    switchCharacterKeys((event.target as HTMLInputElement).checked)

  #close = () => this.dispatchEvent(new CustomEvent('close'))

  // The app owns whether it is open; Escape closes it through the key listener.
  #onCancel = (event: Event) => event.preventDefault()

  #onKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.open) {
      event.preventDefault()
      this.#close()
    }
  }

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener('keydown', this.#onKeydown)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener('keydown', this.#onKeydown)
  }

  render() {
    if (!this.open) {
      return nothing
    }
    return html`
      <dialog
        class="backdrop"
        aria-label="Keyboard shortcuts"
        @click="${this.#close}"
        @cancel="${this.#onCancel}"
      >
        <div class="panel" @click="${(e: Event) => e.stopPropagation()}">
          <header>
            Keyboard shortcuts
            <button class="x" aria-label="Close" @click="${this.#close}">
              ✕
            </button>
          </header>
          <dl>
            ${SHORTCUTS.filter(
              ([, , only]) =>
                !only || only === (this.playerMode ? 'player' : 'live')
            ).map(
              ([key, desc]) => html`
                <dt><kbd>${key}</kbd></dt>
                <dd>${desc}</dd>
              `
            )}
          </dl>
          <label>
            <input
              type="checkbox"
              .checked="${characterKeysOn()}"
              @change="${this.#onCharacterKeys}"
            />
            Use single letters and signs as shortcuts
          </label>
        </div>
      </dialog>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: DevtoolsShortcuts
  }
}
