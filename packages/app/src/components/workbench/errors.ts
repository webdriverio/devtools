import { Element } from '@core/element'
import {
  html,
  css,
  nothing,
  type PropertyValues,
  type TemplateResult
} from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { consume } from '@lit/context'

import {
  besideWorkersOf,
  failureClues,
  requestsWorthReading,
  type CommandLog,
  type ConsoleLog,
  type FailureClue,
  type FailureEvidence,
  type NetworkRequest,
  type TraceActionChild,
  type TraceMutation
} from '@wdio/devtools-shared'
import {
  actionGroupsContext,
  commandContext,
  consoleLogContext,
  mutationContext,
  networkRequestContext,
  playerArchiveContext,
  sourceContext,
  suiteContext,
  type PlayerArchive
} from '../../controller/context.js'
import { TRY_SELECTOR_EVENT } from '../../controller/constants.js'
import { showCommand } from '../search/open-target.js'
import type { SuiteStatsFragment } from '../../controller/types.js'
import {
  collectErrors,
  commandErrors,
  GENERIC_ERROR_TITLE,
  type CollectedError
} from './errors/collect.js'
import { StoredResponseBodies } from './network/stored-bodies.js'
import { buildFailurePrompt } from './failure-prompt.js'
import { resolveSourceFile } from './call-source.js'

import '../copy-button.js'
import './errors/failure-cause.js'
import { emptySkin, errorsSkin } from '../studio/skins/panels.js'

const COMPONENT = 'wdio-devtools-errors'

/** Last three path segments of a `file:line:col` source, so the label stays
 *  short (`step-definitions/steps.ts:31:3`) instead of an absolute path. */
/** What went wrong is the first line; a locator's candidates or a diff follow it. */
function renderMessage(message: string) {
  const [first, ...more] = message.split('\n')
  const rest = more.length
    ? ['\n', html`<div class="error-more">${more.join('\n')}</div>`]
    : nothing
  // Its line breaks are kept, so none may come from this template.
  return html`<div class="error-message">${[first, rest]}</div>`
}

function shortSource(callSource: string): string {
  return callSource.split(/[\\/]/).slice(-3).join('/')
}

/** A live run has no action tree, so a retried test's attempt is told by its time. */
function attemptGroup(
  { timestamp, stepUid }: CommandLog,
  since: number | undefined
): TraceActionChild[] | undefined {
  return since === undefined || stepUid === undefined
    ? undefined
    : [
        {
          group: {
            callId: stepUid,
            title: '',
            startTime: since,
            endTime: timestamp,
            children: []
          }
        }
      ]
}

@customElement(COMPONENT)
export class DevtoolsErrors extends Element {
  /** Shows this failed action alone, instead of every failure of the run, where its name and source already stand above. */
  @property({ attribute: false }) only?: CommandLog

  @consume({ context: commandContext, subscribe: true })
  @state()
  commands: CommandLog[] | undefined = undefined

  @consume({ context: suiteContext, subscribe: true })
  @state()
  suites: Record<string, SuiteStatsFragment>[] | undefined = undefined

  @consume({ context: networkRequestContext, subscribe: true })
  @state()
  networkRequests: NetworkRequest[] | undefined = undefined

  @consume({ context: consoleLogContext, subscribe: true })
  @state()
  consoleLogs: ConsoleLog[] | undefined = undefined

  @consume({ context: actionGroupsContext, subscribe: true })
  @state()
  groups: TraceActionChild[] | undefined = undefined

  @consume({ context: mutationContext, subscribe: true })
  @state()
  mutations: TraceMutation[] | undefined = undefined

  @consume({ context: playerArchiveContext, subscribe: true })
  @state()
  archive?: PlayerArchive

  #storedBodies = new StoredResponseBodies(() => this.requestUpdate())

  @consume({ context: sourceContext, subscribe: true })
  sources: Record<string, string> | undefined = undefined

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-height: 0;
        overflow-y: auto;
        background-color: var(--vscode-editor-background);
        color: var(--vscode-foreground);
      }

      .error-entry {
        padding: 12px 16px 16px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .error-entry + .error-entry {
        border-top: 1px solid var(--hairline);
      }
      /* Side by side where the dock is wide, so both fit its height. */
      .error-entry:has(wdio-devtools-failure-cause) {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
        gap: 12px 24px;
        align-items: start;
      }
      .error-facts {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
      }

      /* Which action, step or test failed — the row heading. Monospace and
         neutral so the red message below it stays the loudest thing in the row. */
      .error-title {
        font-family: var(--vscode-editor-font-family);
        font-size: 12.5px;
        font-weight: 700;
        color: var(--vscode-foreground);
        word-break: break-word;
      }

      /* Clickable source anchor (@ path:line) — the affordance that opens the
         Source tab at the exact line. Styled as a link, not selected text. */
      .error-loc {
        align-self: flex-start;
        font-family: var(--vscode-editor-font-family);
        font-size: 12px;
        font-weight: 600;
        color: var(--accent);
        background: none;
        border: none;
        padding: 0;
        cursor: pointer;
        text-decoration: underline;
        text-decoration-style: dotted;
        text-underline-offset: 3px;
      }
      .error-loc:hover {
        text-decoration-style: solid;
      }
      .error-loc:focus-visible {
        outline: 1px solid var(--accent);
        outline-offset: 2px;
        border-radius: 2px;
      }

      .error-message {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--vscode-charts-red);
        word-break: break-word;
        white-space: pre-wrap;
      }

      /* Aligned key/value block, like the reference viewer's Expected/Received. */
      .error-diff {
        font-family: var(--vscode-editor-font-family);
        font-size: 11.5px;
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: 3px 12px;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .error-diff .label {
        color: var(--vscode-descriptionForeground);
      }
      .error-diff .expected {
        color: var(--vscode-charts-green, #3fb950);
      }
      .error-diff .received {
        color: var(--vscode-charts-red);
      }

      .error-stack {
        margin: 2px 0 0;
      }
      .error-stack summary {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        cursor: pointer;
        user-select: none;
      }
      .error-stack pre {
        font-family: var(--vscode-editor-font-family);
        font-size: 11px;
        white-space: pre-wrap;
        word-break: break-word;
        color: var(--vscode-descriptionForeground);
        max-height: 200px;
        overflow: auto;
        margin: 6px 0 0;
      }

      .empty-state {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        color: var(--vscode-descriptionForeground);
      }
      .empty-state-icon {
        font-size: 40px;
        opacity: 0.3;
      }
      .empty-state-text {
        font-size: 14px;
      }
    `,
    emptySkin,
    errorsSkin
  ]

  // Only the source anchor is interactive — it opens the Source tab at the exact
  // line (app-source-highlight activates the tab + scrolls). The entry itself has
  // no click action.
  #openSource(callSource: string) {
    window.dispatchEvent(
      new CustomEvent('app-source-highlight', { detail: callSource })
    )
  }

  /** The headline is the message with the Expected/Received block already
   *  stripped, so it shows alongside a diff without repeating it. The one case to
   *  hide is the generic fallback: `Error` above a diff is noise, but with no diff
   *  it is all the row says about the failure. */
  #showsHeadline(error: CollectedError): boolean {
    if (!error.message) {
      return false
    }
    const hasDiff = error.expected !== undefined || error.actual !== undefined
    return !(hasDiff && error.message === GENERIC_ERROR_TITLE)
  }

  #renderDiff(error: CollectedError): TemplateResult | typeof nothing {
    if (error.expected === undefined && error.actual === undefined) {
      return nothing
    }
    return html`<div class="error-diff">
      ${
        error.actual !== undefined
          ? html`<span class="label">Actual</span
              ><span class="received">${error.actual}</span>`
          : nothing
      }
      ${
        error.expected !== undefined
          ? html`<span class="label">Expected</span
              ><span class="expected">${error.expected}</span>`
          : nothing
      }
    </div>`
  }

  #clues = new Map<CommandLog, FailureClue[]>()
  #errors: CollectedError[] = []

  // A live run's page changes far more often than what the clues read.
  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.size !== 1 || !changed.has('mutations')) {
      this.#clues.clear()
      this.#errors = this.only
        ? commandErrors([this.only])
        : collectErrors(this.commands, this.suites, this.groups)
    }
  }

  #cluesFor(failed: CommandLog, since?: number): FailureClue[] {
    const known = this.#clues.get(failed)
    if (known) {
      return known
    }
    const clues = failureClues(failed, this.#evidenceFor(failed, since))
    this.#clues.set(failed, clues)
    return clues
  }

  #tryLocator(failed: CommandLog, selector: string) {
    showCommand(failed)
    window.dispatchEvent(
      new CustomEvent(TRY_SELECTOR_EVENT, { detail: selector })
    )
  }

  /** The rows whose worker recorded what can explain a failure: itself, or its test's when it is an error only the test has. */
  #rowsOf(failed: CommandLog, since = 0): CommandLog[] {
    if (failed.command) {
      return [failed]
    }
    return (this.commands ?? []).filter(
      ({ testUid, attempt, timestamp }) =>
        testUid === failed.testUid &&
        attempt === failed.attempt &&
        timestamp >= since
    )
  }

  #evidenceFor(failed: CommandLog, since?: number): FailureEvidence {
    const rows = this.#rowsOf(failed, since)
    // A test that ran no command: nothing says which of the parallel tests' requests are its own.
    if (!rows.length) {
      return { commands: [], networkRequests: [], consoleLogs: [] }
    }
    // Before the bodies are read in: a request's copy no longer tells its worker.
    const own = besideWorkersOf(rows)
    const requests = (this.networkRequests ?? []).filter(own)
    const wanted = new Set(requestsWorthReading(requests, failed))
    return {
      commands: (this.commands ?? []).filter(own),
      networkRequests: requests.map((request) =>
        wanted.has(request)
          ? this.#storedBodies.withBody(request, this.archive)
          : request
      ),
      consoleLogs: (this.consoleLogs ?? []).filter(own),
      groups: this.groups ?? attemptGroup(failed, since)
    }
  }

  #promptFor(failed: CommandLog, clues: readonly FailureClue[]): string {
    const sources = this.sources ?? {}
    return buildFailurePrompt({
      failed,
      clues,
      commands: (this.commands ?? []).filter(besideWorkersOf([failed])),
      sourceOf: (file) => {
        const key = resolveSourceFile(sources, file)
        return key === undefined ? undefined : sources[key]
      }
    })
  }

  #renderEntry(error: CollectedError): TemplateResult {
    const { command, asRow, since } = error
    const failed = command ?? asRow
    const clues = failed ? this.#cluesFor(failed, since) : []
    return html`
      <div class="error-entry">
        <div class="error-facts">${this.#renderFacts(error, clues)}</div>
        ${
          clues.length
            ? html`<wdio-devtools-failure-cause
                .clues="${clues}"
                .tryLocator="${
                  command && this.mutations?.length
                    ? (selector: string) => this.#tryLocator(command, selector)
                    : undefined
                }"
              ></wdio-devtools-failure-cause>`
            : nothing
        }
      </div>
    `
  }

  #renderFacts(
    error: CollectedError,
    clues: readonly FailureClue[]
  ): TemplateResult {
    const { command } = error
    return html`
      ${
        error.title && !this.only
          ? html`<div class="error-title">${error.title}</div>`
          : nothing
      }
      ${
        error.callSource && !this.only
          ? html`<button
              class="error-loc"
              title="Open source at this line"
              @click="${() => this.#openSource(error.callSource!)}"
            >
              @${shortSource(error.callSource)}
            </button>`
          : nothing
      }
      ${this.#showsHeadline(error) ? renderMessage(error.message) : nothing}
      ${this.#renderDiff(error)}
      ${
        error.stack
          ? html`<details class="error-stack">
              <summary>Stack</summary>
              <pre>${error.stack}</pre>
            </details>`
          : nothing
      }
      ${
        command
          ? html`<wdio-devtools-copy-button
              class="self-start"
              label="Copy this failure as a prompt for a coding agent"
              .source="${() => this.#promptFor(command, clues)}"
              >Copy for AI</wdio-devtools-copy-button
            >`
          : nothing
      }
    `
  }

  render() {
    if (!this.#errors.length) {
      return html`
        <div class="empty-state">
          <div class="empty-state-icon">✓</div>
          <div class="empty-state-text">No errors</div>
        </div>
      `
    }
    return html`${this.#errors.map((error) => this.#renderEntry(error))}`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: DevtoolsErrors
  }
}
