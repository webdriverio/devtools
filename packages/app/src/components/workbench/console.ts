import { Element } from '@core/element'
import { PillGlide } from '../pill-glide.js'
import { html, css } from 'lit'
import { customElement, state } from 'lit/decorators.js'
import { consume } from '@lit/context'
import type {
  CommandLog,
  ConsoleLog,
  TracePlayerFrame
} from '@wdio/devtools-shared'

import {
  commandContext,
  consoleLogContext,
  framesContext
} from '../../controller/context.js'
import { runStart } from '../../utils/elapsed.js'
import {
  LOG_ICONS,
  CONSOLE_SOURCE_BADGE,
  REVEAL_LOG_EVENT
} from '../../controller/constants.js'
import {
  filterConsoleLogs,
  formatConsoleArgs,
  CONSOLE_LEVEL_FILTERS,
  type ConsoleLevelFilter
} from './console-filter.js'
import { filterToolbarStyles } from '../shared-styles.js'
import { emptySkin } from '../studio/skins/panels.js'
import { consoleSkin, toolbarSkin } from '../studio/skins/tables.js'

const SOURCE_COMPONENT = 'wdio-devtools-console-logs'
@customElement(SOURCE_COMPONENT)
export class DevtoolsConsoleLogs extends Element {
  readonly pillGlide = new PillGlide(this, '.filter-tabs', '.active')

  static styles = [
    ...Element.styles,
    filterToolbarStyles,
    css`
      :host {
        display: flex;
        flex: 1;
        flex-direction: column;
        background-color: var(--vscode-editor-background);
        min-height: 0;
        position: relative;
      }

      .console-header {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 14px;
        flex-shrink: 0;
      }

      /* ── Log list ── */
      .console-container {
        flex: 1;
        overflow-y: auto;
        font-family: var(--vscode-editor-font-family);
        font-size: 12px;
        padding: 4px 0;
      }

      .log-entry {
        display: grid;
        grid-template-columns: 46px 16px auto 1fr;
        align-items: start;
        gap: 10px;
        padding: 4px 14px;
        border-bottom: 1px solid var(--vscode-panel-border);
        line-height: 1.55;
      }
      .log-entry:hover {
        background-color: var(--vscode-list-hoverBackground);
      }
      .log-entry.log-type-error {
        background-color: color-mix(
          in srgb,
          var(--vscode-charts-red) 6%,
          transparent
        );
      }
      .log-entry.log-type-warn {
        background-color: color-mix(
          in srgb,
          var(--vscode-charts-yellow) 6%,
          transparent
        );
      }

      .log-time {
        text-align: right;
        font-size: 10.5px;
        color: var(--vscode-editorLineNumber-foreground);
        font-variant-numeric: tabular-nums;
        user-select: none;
      }
      .log-icon {
        text-align: center;
        line-height: 1.55;
        color: var(--vscode-descriptionForeground);
      }
      .log-entry.log-type-error .log-icon,
      .log-entry.log-type-error .log-message {
        color: var(--vscode-charts-red);
      }
      .log-entry.log-type-warn .log-icon,
      .log-entry.log-type-warn .log-message {
        color: var(--vscode-charts-yellow);
      }
      .log-entry.log-type-info .log-icon {
        color: var(--vscode-charts-blue);
      }

      .log-entry.revealed {
        outline: 2px solid var(--accent);
        outline-offset: -2px;
      }
      .log-badge {
        justify-self: start;
        font-size: 9.5px;
        line-height: 1.55;
        font-weight: 700;
        letter-spacing: 0.4px;
        padding: 2px 6px;
        border-radius: 5px;
      }
      .b-test {
        color: var(--vscode-charts-green);
        background: color-mix(
          in srgb,
          var(--vscode-charts-green) 14%,
          transparent
        );
      }
      .b-runner {
        color: var(--accent);
        background: color-mix(in srgb, var(--accent) 14%, transparent);
      }
      .b-browser {
        color: var(--vscode-charts-blue);
        background: color-mix(
          in srgb,
          var(--vscode-charts-blue) 14%,
          transparent
        );
      }

      .log-message {
        color: var(--vscode-foreground);
        white-space: pre-wrap;
        word-break: break-word;
      }

      .empty-state {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 12px;
        color: var(--vscode-descriptionForeground);
      }
      .empty-state-icon {
        font-size: 48px;
        opacity: 0.3;
      }
      .empty-state-text {
        font-size: 14px;
      }
    `,
    toolbarSkin,
    emptySkin,
    consoleSkin
  ]

  @consume({ context: consoleLogContext, subscribe: true })
  logs: ConsoleLog[] | undefined = undefined

  @consume({ context: commandContext, subscribe: true })
  commands: CommandLog[] | undefined = undefined

  @consume({ context: framesContext, subscribe: true })
  frames: TracePlayerFrame[] | undefined = undefined

  @state()
  private searchText = ''

  /** The line a link asked for, marked until the next one. */
  @state()
  private revealedAt?: number

  @state()
  private activeLevel: ConsoleLevelFilter = 'all'

  #onReveal = async (event: Event) => {
    this.revealedAt = (event as CustomEvent<number>).detail
    this.searchText = ''
    this.activeLevel = 'all'
    await this.updateComplete
    this.shadowRoot
      ?.querySelector('.log-entry.revealed')
      ?.scrollIntoView({ block: 'center' })
  }

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener(REVEAL_LOG_EVENT, this.#onReveal)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener(REVEAL_LOG_EVENT, this.#onReveal)
  }

  #formatElapsedTime(timestamp: number, start: number): string {
    // Browser and terminal logs are stamped by different clocks, so an entry
    // can predate the first captured one; clamped because a negative elapsed
    // (and `-0.0s` from sub-100ms skew) describes nothing a reader can use.
    const elapsed = Math.max(0, timestamp - start) / 1000
    return `${elapsed.toFixed(1)}s`
  }

  #renderToolbar() {
    return html`
      <div class="console-header">
        <input
          class="search-input"
          type="text"
          placeholder="Filter logs"
          .value=${this.searchText}
          @input=${(e: Event) => {
            this.searchText = (e.target as HTMLInputElement).value
          }}
        />
        <div class="filter-tabs" role="group" aria-label="Console level">
          ${CONSOLE_LEVEL_FILTERS.map(
            ({ key, label }) => html`
              <button
                class="filter-tab ${this.activeLevel === key ? 'active' : ''}"
                aria-pressed="${this.activeLevel === key}"
                @click=${() => {
                  this.activeLevel = key
                }}
              >
                ${label}
              </button>
            `
          )}
        </div>
      </div>
    `
  }

  #renderEmptyState() {
    return html`
      <div class="empty-state">
        <div class="empty-state-icon">📋</div>
        <div class="empty-state-text">No console logs captured</div>
      </div>
    `
  }

  #renderLogEntry(log: ConsoleLog, start: number) {
    // `LOG_ICONS` is keyed by the levels that have an icon of their own, so a
    // miss here is a real absence — unlike `log.type`/`log.timestamp`, which
    // `ConsoleLog` requires and which are therefore rendered unguarded.
    const icon = LOG_ICONS[log.type] ?? LOG_ICONS.log
    const badge = log.source ? CONSOLE_SOURCE_BADGE[log.source] : undefined
    return html`
      <div
        class="log-entry log-type-${log.type} ${
          log.timestamp === this.revealedAt ? 'revealed' : ''
        }"
      >
        <div class="log-time">
          ${this.#formatElapsedTime(log.timestamp, start)}
        </div>
        <div class="log-icon">${icon}</div>
        ${
          badge
            ? html`<span class="log-badge ${badge.class}">${badge.label}</span>`
            : html`<span></span>`
        }
        <span class="log-message">${formatConsoleArgs(log.args)}</span>
      </div>
    `
  }

  render() {
    if (!this.logs || this.logs.length === 0) {
      return this.#renderEmptyState()
    }
    const visible = filterConsoleLogs(
      this.logs,
      this.activeLevel,
      this.searchText
    )
    const start = runStart(this.commands, this.frames) ?? this.logs[0].timestamp
    return html`
      ${this.#renderToolbar()}
      <div class="console-container" tabindex="0">
        ${
          visible.length
            ? visible.map((log) => this.#renderLogEntry(log, start))
            : html`<div class="empty-state-text" style="padding: 16px 14px">
                No logs match the current filter.
              </div>`
        }
      </div>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [SOURCE_COMPONENT]: DevtoolsConsoleLogs
  }
}
