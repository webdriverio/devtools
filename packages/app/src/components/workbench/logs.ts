import { Element } from '@core/element'
import {
  html,
  css,
  nothing,
  type PropertyValues,
  type TemplateResult
} from 'lit'
import { customElement, state } from 'lit/decorators.js'

import { consume } from '@lit/context'
import type { CommandLog, TracePlayerFrame } from '@wdio/devtools-shared'
import type { CommandEndpoint } from '@wdio/protocols'

import { commandContext, framesContext } from '../../controller/context.js'
import { runStart } from '../../utils/elapsed.js'
import { formatTimecode } from '../browser/trace-timeline-utils.js'
import { commandCategory } from './actionItems/category.js'
import { entryDuration, formatDuration } from './actionItems/duration.js'
import { rowLabel } from './actionItems/target.js'
import { keyValueCardStyles } from '../shared-styles.js'
import { logSkin } from '../studio/skins/panels.js'
import { toolbarSkin } from '../studio/skins/tables.js'

const SOURCE_COMPONENT = 'wdio-devtools-logs'

// The protocol tables are a large payload the dashboard only needs once a
// command is selected, so they are imported on demand and memoised here.
let commandDefinitions: Record<string, CommandEndpoint> | undefined
let commandDefinitionsLoad: Promise<Record<string, CommandEndpoint>> | undefined

function loadCommandDefinitions(): Promise<Record<string, CommandEndpoint>> {
  commandDefinitionsLoad ??= import('@wdio/protocols').then((protocols) => {
    const {
      WebDriverProtocol,
      AppiumProtocol,
      ChromiumProtocol,
      SauceLabsProtocol,
      SeleniumProtocol,
      GeckoProtocol,
      WebDriverBidiProtocol
    } = protocols
    commandDefinitions = Object.values({
      ...WebDriverProtocol,
      ...AppiumProtocol,
      ...ChromiumProtocol,
      ...SauceLabsProtocol,
      ...SeleniumProtocol,
      ...GeckoProtocol,
      ...WebDriverBidiProtocol
    }).reduce(
      (acc, endpoint) => {
        for (const cmdDesc of Object.values(endpoint)) {
          acc[cmdDesc.command] = cmdDesc as CommandEndpoint
        }
        return acc
      },
      {} as Record<string, CommandEndpoint>
    )
    return commandDefinitions
  })
  return commandDefinitionsLoad
}

/** A navigation's result repeats every request of the page, which the Network tab lists. */
const repeatsNetwork = (key: string, result: object): boolean =>
  key === 'resources' && 'resourceCount' in result

/** Detail view of one command in the Log tab: the one the window's
 *  `show-command` event names, which the Actions row, the player timeline and
 *  keyboard command navigation dispatch. */
@customElement(SOURCE_COMPONENT)
export class DevtoolsCommandLogs extends Element {
  /** Derived from `command` on every change, so a definition can never outlive
   *  the command it describes. */
  #commandDefinition?: CommandEndpoint

  @state() private command?: CommandLog

  @consume({ context: commandContext, subscribe: true })
  commands: CommandLog[] | undefined = undefined

  @consume({ context: framesContext, subscribe: true })
  frames: TracePlayerFrame[] | undefined = undefined

  static styles = [
    ...Element.styles,
    keyValueCardStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        min-height: 0;
        color: var(--vscode-foreground);
      }

      .cmd-empty {
        flex: 1;
        display: grid;
        place-items: center;
        color: var(--vscode-descriptionForeground);
        font-size: 13px;
      }

      .cmd-head {
        flex: none;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 12px 14px;
        border-bottom: 1px solid var(--vscode-panel-border);
      }
      .cat-dot {
        width: 9px;
        height: 9px;
        border-radius: 3px;
        flex: none;
      }
      .cat-navigation {
        background: var(--vscode-charts-blue);
      }
      .cat-input {
        background: var(--vscode-charts-purple);
      }
      .cat-assertion {
        background: var(--vscode-charts-green);
      }
      .cat-query {
        background: var(--vscode-charts-yellow);
      }
      .cat-other {
        background: var(--vscode-descriptionForeground);
      }
      .cmd-name {
        font-family: var(--vscode-editor-font-family);
        font-weight: 700;
        font-size: 14px;
      }
      .cmd-target {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: var(--vscode-editor-font-family);
        font-size: 13px;
        color: var(--vscode-descriptionForeground);
      }
      .cmd-when {
        flex: none;
        font-size: 11.5px;
        color: var(--vscode-descriptionForeground);
        font-variant-numeric: tabular-nums;
      }
      .cmd-dur {
        font-weight: 600;
        color: var(--vscode-foreground);
      }
      .cmd-ref {
        flex: none;
        margin-left: auto;
        font-size: 12px;
        color: var(--accent);
        text-decoration: none;
      }
      .cmd-ref:hover {
        text-decoration: underline;
      }

      .cmd-body {
        flex: 1;
        overflow: auto;
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .dsec > h4 {
        font-size: 10.5px;
        letter-spacing: 0.6px;
        text-transform: uppercase;
        color: var(--vscode-descriptionForeground);
        margin-bottom: 8px;
      }
      .cmd-desc {
        font-size: 12.5px;
        color: var(--vscode-descriptionForeground);
        line-height: 1.65;
      }

      .cmd-error {
        color: var(--vscode-charts-red);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }

      .kv {
        grid-template-columns: minmax(80px, 20%) 1fr;
      }
      .kv .v.empty {
        color: var(--vscode-editorLineNumber-foreground);
      }
    `,
    toolbarSkin,
    logSkin
  ]

  /** A stable field rather than a bound method or inline arrow: only the exact
   *  reference that was added can be removed again. */
  #onShowCommand = (event: Event): void => {
    this.command = (event as CustomEvent<CommandEventProps>).detail.command
  }

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener('show-command', this.#onShowCommand)
  }

  // Lit calls connectedCallback again on every re-connect, so a listener left
  // behind keeps a discarded panel alive on `window` — it leaks, and it keeps
  // reacting to selections meant for the panel that replaced it.
  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener('show-command', this.#onShowCommand)
  }

  // Untyped map: `keyof this` drops private members, so `PropertyValues<this>`
  // cannot name the internal `command` state this derivation keys on.
  willUpdate(changed: PropertyValues): void {
    if (changed.has('command')) {
      this.#resolveDefinition(this.command)
    }
  }

  #resolveDefinition(command?: CommandLog): void {
    this.#commandDefinition =
      command && commandDefinitions
        ? commandDefinitions[command.command]
        : undefined
    if (!command || commandDefinitions) {
      return
    }
    void loadCommandDefinitions().then((definitions) => {
      // Another command may have been selected while the tables loaded.
      if (this.command === command) {
        this.#commandDefinition = definitions[command.command]
        this.requestUpdate()
      }
    })
  }

  #stringify(value: unknown): string {
    if (typeof value === 'string') {
      return value
    }
    try {
      return JSON.stringify(value, null, 2)
    } catch {
      return String(value)
    }
  }

  #renderKvCard(rows: Array<[string, unknown]>): TemplateResult {
    return html`
      <div class="kv-card">
        ${rows.map(([key, value]) => {
          const isEmpty = value === null || value === undefined
          return html`<div class="kv">
            <span class="k">${key}</span>
            <span class="v ${isEmpty ? 'empty' : ''}"
              >${isEmpty ? 'null' : this.#stringify(value)}</span
            >
          </div>`
        })}
      </div>
    `
  }

  #renderParameters() {
    const args = this.command!.args || []
    if (args.length === 0) {
      return nothing
    }
    const rows = args.map((val, i): [string, unknown] => [
      this.#commandDefinition?.parameters?.[i]?.name ?? `argument ${i + 1}`,
      val
    ])
    return html`
      <div class="dsec">
        <h4>Parameters</h4>
        ${this.#renderKvCard(rows)}
      </div>
    `
  }

  #renderResult() {
    const result = this.command!.result
    if (result === null || result === undefined) {
      return nothing
    }
    const rows: Array<[string, unknown]> =
      typeof result === 'object'
        ? Object.entries(result).filter(([key]) => !repeatsNetwork(key, result))
        : [['value', result]]
    return html`
      <div class="dsec">
        <h4>Result</h4>
        ${this.#renderKvCard(rows)}
      </div>
    `
  }

  render() {
    if (!this.command) {
      return html`<div class="cmd-empty">
        Select a command to view its details
      </div>`
    }
    const { command } = this
    const { name, target } = rowLabel(command)
    const took = entryDuration(command, undefined)
    const start = runStart(this.commands, this.frames) ?? command.timestamp
    const definition = this.#commandDefinition
    return html`
      <div class="cmd-head">
        <span class="cat-dot cat-${commandCategory(command.command)}"></span>
        <span class="cmd-name">${name}</span>
        ${target ? html`<span class="cmd-target">${target}</span>` : nothing}
        <span class="cmd-when"
          >${
            took === undefined
              ? nothing
              : html`<b class="cmd-dur">${formatDuration(took)}</b> `
          }${
            command.startTime === undefined
              ? 'at'
              : `from ${formatTimecode(command.startTime - start)} to`
          }
          ${formatTimecode(command.timestamp - start)}</span
        >
        ${
          definition
            ? html`<a class="cmd-ref" href="${definition.ref}" target="_blank"
                >Reference ↗</a
              >`
            : nothing
        }
      </div>
      <div class="cmd-body" tabindex="0">
        ${
          command.error
            ? html`<div class="dsec">
                <h4>Error</h4>
                <div class="cmd-error">${command.error.message}</div>
              </div>`
            : nothing
        }
        ${
          definition?.description
            ? html`<div class="dsec">
                <h4>Description</h4>
                <div class="cmd-desc">${definition.description}</div>
              </div>`
            : nothing
        }
        ${this.#renderParameters()} ${this.#renderResult()}
      </div>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [SOURCE_COMPONENT]: DevtoolsCommandLogs
  }
}
