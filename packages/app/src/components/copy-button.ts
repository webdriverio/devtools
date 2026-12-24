import { Element } from '@core/element'
import { css, html } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'

import '~icons/mdi/content-copy.js'
import '~icons/mdi/check.js'

const COMPONENT = 'wdio-devtools-copy-button'
const CONFIRM_MS = 1500
const SAYS = { copied: 'Copied', failed: 'Could not copy' }

/** Copies its text, or what `source` builds when clicked, and says so; its slot is the visible label beside the icon. */
@customElement(COMPONENT)
export class DevtoolsCopyButton extends Element {
  @property({ type: String })
  text = ''

  /** Builds the text on click, for one too costly to build on every render. */
  @property({ attribute: false })
  source?: () => string | Promise<string>

  @property({ type: String })
  label = 'Copy'

  @state()
  private went?: 'copied' | 'failed'

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: inline-flex;
        flex: none;
      }
      button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 6px;
        border-radius: 5px;
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
      }
      button:hover {
        color: var(--vscode-foreground);
        background: var(--vscode-toolbar-hoverBackground);
      }
      button:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 1px;
      }
      button.copied {
        color: var(--vscode-charts-green);
      }
      button.failed {
        color: var(--vscode-charts-red);
      }
    `
  ]

  #copy = async () => {
    try {
      await navigator.clipboard.writeText(
        this.source ? await this.source() : this.text
      )
    } catch (error) {
      console.warn('Could not copy to the clipboard', error)
      this.#say('failed')
      return
    }
    this.#say('copied')
  }

  #say(went: 'copied' | 'failed'): void {
    this.went = went
    setTimeout(() => (this.went = undefined), CONFIRM_MS)
  }

  render() {
    return html`<button
      class="${this.went ?? ''}"
      title="${this.label}"
      aria-label="${this.went ? SAYS[this.went] : this.label}"
      @click="${this.#copy}"
    >
      ${
        this.went === 'copied'
          ? html`<icon-mdi-check></icon-mdi-check>`
          : html`<icon-mdi-content-copy></icon-mdi-content-copy>`
      }${this.went === 'failed' ? SAYS.failed : html`<slot></slot>`}
    </button>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: DevtoolsCopyButton
  }
}
