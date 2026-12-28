import { css, html, nothing } from 'lit'
import { customElement, property } from 'lit/decorators.js'

import type { CommandLog } from '@wdio/devtools-shared'

import { ActionItem } from './item.js'
import type { RowToggleDetail } from '../action-tree.js'
import {
  ERRORS_TAB,
  OPEN_DOCK_TAB_EVENT,
  SOURCE_TAB
} from '../../../controller/constants.js'
import { actionIcon } from './action-icon.js'
import { rowLabel } from './target.js'
import '~icons/mdi/chevron-right.js'

const SOURCE_COMPONENT = 'wdio-devtools-command-item'

@customElement(SOURCE_COMPONENT)
export class CommandItem extends ActionItem {
  // The chevron sits over the row's button rather than inside it (a button holds no button), positioned within the indent.
  static styles = [
    ...ActionItem.styles,
    css`
      .row {
        position: relative;
        display: flex;
        flex: 1 1 auto;
        min-width: 0;
      }
      button.toggle,
      :host([active]) button.toggle,
      :host([failed]) button.toggle,
      :host([failed][active]) button.toggle {
        position: absolute;
        left: 0.25rem;
        top: 0;
        bottom: 0;
        z-index: 2;
        min-height: 0;
        display: flex;
        align-items: center;
        background: none;
        box-shadow: none;
      }
      .target {
        color: var(--vscode-descriptionForeground);
      }
      .toggle-space {
        width: 22px;
      }
    `
  ]

  @property({ type: Object, attribute: true })
  entry?: CommandLog

  /** Key a row that issued other rows (a wait's reads) toggles them by; unset on a row that issued none. */
  @property({ attribute: false })
  toggleKey?: string

  /** Whether the rows this one issued are rendered below it. */
  @property({ type: Boolean, reflect: true })
  expanded = false

  /** Set when this row's error is a poll its passing wait retried past: shown neutral, the message kept in its title. */
  @property({ type: Boolean })
  retried = false

  willUpdate(): void {
    this.failed = Boolean(this.entry?.error) && !this.retried
    this.running = this.entry?.running === true
  }

  #retriedTitle(): string | undefined {
    const message = (this.entry?.error as { message?: string } | undefined)
      ?.message
    return this.retried && message
      ? `Retried past by its wait: ${message}`
      : undefined
  }

  #highlightLine() {
    if (!this.entry) {
      return
    }
    this.requestReveal()
    window.dispatchEvent(
      new CustomEvent<CommandEventProps>('show-command', {
        detail: { command: this.entry }
      })
    )
    // The line it ran on is shown there; errors that opened by themselves would hide it.
    if (this.entry.callSource) {
      window.dispatchEvent(
        new CustomEvent(OPEN_DOCK_TAB_EVENT, {
          detail: { label: SOURCE_TAB, insteadOf: ERRORS_TAB, unasked: true }
        })
      )
    }
  }

  #toggle() {
    if (!this.toggleKey) {
      return
    }
    this.dispatchEvent(
      new CustomEvent<RowToggleDetail>('group-toggle', {
        detail: { key: this.toggleKey, expanded: this.expanded },
        bubbles: true,
        composed: true
      })
    )
  }

  // A button of its own beside the row's, so the row still selects; the right and left keys on the row press it.
  #renderToggle(label: string) {
    if (!this.toggleKey) {
      return
    }
    return html`<button
      class="toggle flex-none"
      tabindex="-1"
      aria-label="${this.expanded ? 'Collapse' : 'Expand'} ${label}"
      aria-expanded=${this.expanded ? 'true' : 'false'}
      @click=${() => this.#toggle()}
    >
      <icon-mdi-chevron-right
        class="w-[14px] h-[14px] block shrink-0 mx-1 transition-transform ${
          this.expanded ? 'rotate-90' : ''
        }"
      ></icon-mdi-chevron-right>
    </button>`
  }

  render() {
    if (!this.entry) {
      return
    }

    const entry = this.entry
    const { name: label, target } = rowLabel(entry)
    return html`<div class="row">
      ${this.#renderToggle(label)}
      <button
        data-row
        tabindex="-1"
        class="flex px-1 w-full items-center hover:bg-toolbarHoverBackground"
        title=${this.#retriedTitle() ?? entry.title ?? nothing}
        @click="${() => this.#highlightLine()}"
      >
        ${
          this.toggleKey
            ? html`<span class="toggle-space flex-none"></span>`
            : nothing
        }
        ${this.iconChip(actionIcon(entry, this.failed))}
        <code class="label text-[12.5px] ${this.failed ? 'text-chartsRed' : ''}"
          >${label}${target ? html` <span class="target">${target}</span>` : nothing}</code
        >
        ${this.renderTime()}
      </button>
    </div>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [SOURCE_COMPONENT]: CommandItem
  }
}
