import { Element } from '@core/element'
import { html, nothing } from 'lit'
import { customElement, state } from 'lit/decorators.js'

const APP_NOTICE = 'wdio-devtools-app-notice'

/** The latest `app-logs` message (a refused rerun, a run the framework cannot launch), until it is dismissed. */
@customElement(APP_NOTICE)
export class DevtoolsAppNotice extends Element {
  @state() message?: string

  #onMessage = (event: Event): void => {
    this.message = (event as CustomEvent<string>).detail
  }

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener('app-logs', this.#onMessage)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener('app-logs', this.#onMessage)
  }

  render() {
    if (!this.message) {
      return nothing
    }
    return html`<div
      role="status"
      class="absolute bottom-10 left-1/2 -translate-x-1/2 z-30 flex items-start gap-3 px-3 py-2 rounded border shadow max-w-[min(640px,90%)]"
      style="background: var(--vscode-editor-background); border-color: var(--vscode-editorWarning-foreground); color: var(--vscode-foreground);"
    >
      <span>${this.message}</span>
      <button
        aria-label="Dismiss"
        @click="${() => {
          this.message = undefined
        }}"
      >
        ✕
      </button>
    </div>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [APP_NOTICE]: DevtoolsAppNotice
  }
}
