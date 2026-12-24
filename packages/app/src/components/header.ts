import { Element } from '@core/element'
import { html, css, nothing } from 'lit'
import { customElement, property, query } from 'lit/decorators.js'

import '~icons/custom/logo.svg'
import '~icons/mdi/white-balance-sunny.js'
import '~icons/mdi/moon-waning-crescent.js'
import '~icons/mdi/check.js'
import '~icons/mdi/keyboard-outline.js'
import '~icons/mdi/upload.js'
import '~icons/mdi/magnify.js'

import {
  applyDarkMode,
  onThemeChange,
  prefersDarkMode,
  storeDarkMode
} from '../controller/theme.js'
import {
  HOSTED_PLAYER,
  OPEN_SEARCH_EVENT,
  SHOW_SHORTCUTS_EVENT,
  SWITCH_THEME_EVENT,
  TRACE_FILE_ACCEPT
} from '../controller/constants.js'
import { crossfade } from '../utils/crossfade.js'
import { SEARCH_KEY_LABEL } from '../controller/keyboard.js'
import { announceTraceSources, takePickedSources } from '../utils/trace-file.js'
import './progress-button.js'
import type { ButtonProgress } from './progress-button.js'
import { headerSkin } from './studio/skins/header.js'

@customElement('wdio-devtools-header')
export class DevtoolsHeader extends Element {
  /** Whether a run is on screen to search. */
  @property({ type: Boolean }) searchable = false

  /** Another trace, on its way while one is on screen. */
  @property({ attribute: false }) opening?: ButtonProgress

  // Read per instance, not once per module load: a header built after the theme
  // changed elsewhere would otherwise render the icon of the old one.
  #darkMode = prefersDarkMode()

  #unwatchTheme?: () => void

  constructor() {
    super()
    applyDarkMode(this.#darkMode)
  }

  connectedCallback(): void {
    super.connectedCallback()
    // Another window stored a theme, or the OS flipped while nothing is stored:
    // either way the icon has to follow, or it contradicts the document.
    this.#unwatchTheme = onThemeChange((dark) => this.#renderTheme(dark))
    window.addEventListener(SWITCH_THEME_EVENT, this.#switchMode)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener(SWITCH_THEME_EVENT, this.#switchMode)
    this.#unwatchTheme?.()
    this.#unwatchTheme = undefined
  }

  // The one place the header adopts a theme: icon and document move together.
  #renderTheme(dark: boolean): void {
    this.#darkMode = dark
    applyDarkMode(dark)
    this.requestUpdate()
  }

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: flex;
        align-items: center;
        gap: 10px;
        box-sizing: border-box;
        height: 40px;
        width: 100%;
      }

      icon-custom-logo {
        flex: none;
        width: 28px;
        height: 28px;
        /* Left inset set on the element itself (deterministic) rather than
           :host padding. */
        margin-left: 16px;
        border-radius: 8px;
        overflow: hidden;
      }

      h1 {
        font-size: 15px;
        font-weight: 700;
        letter-spacing: 0.2px;
        color: var(--vscode-foreground);
      }

      .search {
        display: flex;
        align-items: center;
        gap: 8px;
        width: min(340px, 34vw);
        margin: 0 auto;
        padding: 4px 8px 4px 10px;
        border-radius: 10px;
        font-size: 12.5px;
        color: var(--vscode-descriptionForeground);
        background: var(--raised);
        transition: color 0.15s;
      }
      .search:hover {
        color: var(--vscode-foreground);
      }
      .search:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 1px;
      }
      .search kbd {
        margin-left: auto;
        font-family: inherit;
        font-size: 11px;
      }
      .search span,
      h1 {
        white-space: nowrap;
      }
      @media (width < 760px) {
        h1 {
          position: absolute;
          clip-path: inset(50%);
        }
      }
      @media (width < 520px) {
        .search {
          width: auto;
          padding-right: 10px;
        }
        .search :is(span, kbd) {
          display: none;
        }
      }

      wdio-devtools-progress-button {
        --button-fill: transparent;
        --button-hover: var(--raised);
        --button-ink: inherit;
        --button-width: 32px;
        --button-height: 32px;
        --button-radius: 6px;
        --bar-width: 190px;
        --bar-fill: var(--accent);
        --bar-ink: var(--accent-foreground);
        --bar-lift: 7px;
        --said-size: 11px;
      }
      wdio-devtools-progress-button[data-stage='busy'] {
        margin: 0 8px;
      }
    `,
    headerSkin
  ]

  render() {
    return html`
      <icon-custom-logo></icon-custom-logo>
      <h1>WebdriverIO Devtools</h1>
      ${this.searchable ? this.#searchButton() : nothing}
      <nav
        aria-label="Dashboard settings"
        class="${this.searchable ? '' : 'ml-auto'} mr-3 flex items-center"
      >
        ${HOSTED_PLAYER ? this.#openTraceButton() : nothing}
        <button
          class="p-2"
          title="Switch to the ${this.#darkMode ? 'light' : 'dark'} theme"
          aria-label="Switch to the ${this.#darkMode ? 'light' : 'dark'} theme"
          @click="${this.#switchMode}"
        >
          <icon-mdi-moon-waning-crescent
            class="${this.#darkMode ? 'hidden' : 'show'}"
          ></icon-mdi-moon-waning-crescent>
          <icon-mdi-white-balance-sunny
            class="${this.#darkMode ? 'show' : 'hidden'}"
          ></icon-mdi-white-balance-sunny>
        </button>
        <button
          class="p-2"
          title="Keyboard shortcuts"
          aria-label="Keyboard shortcuts"
          @click="${() =>
            window.dispatchEvent(new CustomEvent(SHOW_SHORTCUTS_EVENT))}"
        >
          <icon-mdi-keyboard-outline></icon-mdi-keyboard-outline>
        </button>
      </nav>
    `
  }

  #searchButton() {
    return html`<button
      class="search"
      aria-label="Search this run"
      aria-keyshortcuts="${SEARCH_KEY_LABEL === '⌘K' ? 'Meta+K' : 'Control+K'}"
      @click="${() => window.dispatchEvent(new CustomEvent(OPEN_SEARCH_EVENT))}"
    >
      <icon-mdi-magnify aria-hidden="true"></icon-mdi-magnify>
      <span>Search this run</span>
      <kbd aria-hidden="true">${SEARCH_KEY_LABEL}</kbd>
    </button>`
  }

  @query('input[type="file"]') traceInput?: HTMLInputElement

  #openTraceButton() {
    return html`
      <wdio-devtools-progress-button
        name="Open trace .zip files, or drop a folder of them on the page"
        .progress="${this.opening}"
        @click="${() => this.traceInput?.click()}"
      >
        <icon-mdi-upload></icon-mdi-upload>
        <icon-mdi-check slot="done"></icon-mdi-check>
      </wdio-devtools-progress-button>
      <input
        type="file"
        accept="${TRACE_FILE_ACCEPT}"
        multiple
        hidden
        @change="${() => this.#onTracePicked(this.traceInput)}"
      />
    `
  }

  #onTracePicked(input?: HTMLInputElement) {
    announceTraceSources(this, takePickedSources(input))
  }

  #switchMode = () => {
    const dark = !this.#darkMode
    storeDarkMode(dark)
    void crossfade(() => {
      this.#renderTheme(dark)
      return this.updateComplete
    })
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wdio-devtools-header': DevtoolsHeader
  }
}
