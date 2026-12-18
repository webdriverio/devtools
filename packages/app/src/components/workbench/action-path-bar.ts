import { Element } from '@core/element'
import { html, css, nothing } from 'lit'
import { customElement, state } from 'lit/decorators.js'
import { consume } from '@lit/context'

import type { CommandLog, TraceActionChild } from '@wdio/devtools-shared'

import {
  actionGroupsContext,
  commandContext,
  suiteContext
} from '../../controller/context.js'
import type { SuiteStatsFragment } from '../../controller/types.js'
import { actionPath } from './action-path.js'

const COMPONENT = 'wdio-devtools-action-path'

/** Names whose snapshot the preview shows. */
@customElement(COMPONENT)
export class DevtoolsActionPath extends Element {
  @consume({ context: suiteContext, subscribe: true })
  suites: Record<string, SuiteStatsFragment>[] | undefined = undefined

  @consume({ context: actionGroupsContext, subscribe: true })
  groups?: TraceActionChild[]

  @consume({ context: commandContext, subscribe: true })
  commands: CommandLog[] | undefined = undefined

  @state()
  private selected?: CommandLog

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      nav {
        display: flex;
        align-items: center;
        gap: 6px;
        height: 24px;
        padding: 0 12px;
        font-size: 11.5px;
        color: var(--vscode-descriptionForeground);
        white-space: nowrap;
        overflow: hidden;
      }
      span {
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 1ch;
      }
      .code {
        font-family: var(--vscode-editor-font-family, monospace);
      }
      span:last-child {
        color: var(--vscode-foreground);
        flex-shrink: 0;
      }
      span.hint {
        color: var(--vscode-descriptionForeground);
      }
      .sep {
        flex-shrink: 0;
        opacity: 0.6;
      }
    `
  ]

  #onShowCommand = (event: Event) => {
    this.selected = (event as CustomEvent<{ command?: CommandLog }>).detail
      ?.command
  }

  // A page load picked in the list is no command, so the path of the last one would mislabel the preview.
  #onSelectMutation = () => {
    this.selected = undefined
  }

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener('show-command', this.#onShowCommand)
    window.addEventListener('app-mutation-select', this.#onSelectMutation)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener('show-command', this.#onShowCommand)
    window.removeEventListener('app-mutation-select', this.#onSelectMutation)
  }

  /** The selected command as the run holds it now: a running row is replaced by its finished one, which keeps its id. */
  #current(): CommandLog | undefined {
    const selected = this.selected
    return selected
      ? this.commands?.find(
          (command) =>
            command === selected ||
            (selected.id !== undefined &&
              command.id === selected.id &&
              command.testUid === selected.testUid)
        )
      : undefined
  }

  render() {
    const selected = this.#current()
    // Always rendered, so the preview below never changes size.
    if (!selected) {
      return html`<nav aria-label="Selected action">
        <span class="hint">Select an action to see where it ran</span>
      </nav>`
    }
    const parts = actionPath(selected, {
      suites: this.suites,
      groups: this.groups,
      commands: this.commands
    })
    return html`<nav aria-label="Selected action">
      ${parts.map(
        (part, index) =>
          html`${index ? html`<span class="sep" aria-hidden="true">›</span>` : nothing}<span
              class="${part.code ? 'code' : ''}"
              title="${part.label}"
              >${part.label}</span
            >`
      )}
    </nav>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: DevtoolsActionPath
  }
}
