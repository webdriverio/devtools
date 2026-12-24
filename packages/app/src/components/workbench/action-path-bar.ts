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

  /** A page load is what the preview shows, so no action's path belongs over it. */
  @state()
  private pageLoad = false

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: block;
        flex: 1;
        min-width: 0;
        container-type: inline-size;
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
        min-width: 6ch;
      }
      .code {
        font-family: var(--vscode-editor-font-family, monospace);
      }
      span:last-child {
        color: var(--vscode-foreground);
        flex-shrink: 0.3;
      }
      span.hint {
        color: var(--vscode-descriptionForeground);
      }
      .sep {
        min-width: 0;
        flex-shrink: 0;
        opacity: 0.6;
      }
      /* Too narrow for the whole path: the action itself is what matters. */
      @container (max-width: 260px) {
        span:not(:last-child) {
          display: none;
        }
        span:last-child {
          flex-shrink: 1;
        }
      }
    `
  ]

  #onShowCommand = (event: Event) => {
    this.selected = (event as CustomEvent<{ command?: CommandLog }>).detail
      ?.command
    this.pageLoad = false
  }

  #onSelectMutation = () => {
    this.selected = undefined
    this.pageLoad = true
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
    // Until an action is picked the preview follows the run, and this names what it follows.
    const latest = this.commands?.[this.commands.length - 1]
    const selected = this.#current() ?? (this.pageLoad ? undefined : latest)
    // Always rendered, so the preview below never changes size.
    if (!selected) {
      return html`<nav aria-label="Selected action">
        <span class="hint"
          >${this.pageLoad ? 'Page loaded' : 'Actions show here as they run'}</span
        >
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
