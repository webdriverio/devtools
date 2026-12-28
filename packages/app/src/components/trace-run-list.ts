import { Element } from '@core/element'
import { html, css, nothing } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { TRACE_OUTCOME } from '@wdio/devtools-shared'

import { TRACE_RUN_SELECT_EVENT } from '../controller/constants.js'
import type { TraceRunEntry } from '../controller/trace-run.js'
import {
  stateIcon,
  STATE_ICON_STYLES,
  type StateIconKind
} from './sidebar/state-icon.js'
import './workbench/actions.js'

import { ownPaths } from '../utils/own-path.js'
import { traceName } from '../utils/trace-summary.js'
import { RowFocus } from './row-focus.js'
import { RUN_CARD_STYLES, renderRunCard } from './run-card.js'
import { formatDuration } from './workbench/actionItems/duration.js'

import '~icons/mdi/chevron-left.js'
import '~icons/mdi/chevron-right.js'
import { traceListSkin } from './studio/skins/tree.js'

/** Height of a trace's row: its name and its path, one line each. */
const TRACE_ROW_HEIGHT = 44

const OUTCOME_ICON: Record<string, StateIconKind> = {
  [TRACE_OUTCOME.PASSED]: 'passed',
  [TRACE_OUTCOME.FAILED]: 'failed',
  [TRACE_OUTCOME.UNKNOWN]: 'idle'
}

const OUTCOME_NOTE: Record<string, string> = {
  [TRACE_OUTCOME.PASSED]: 'Passed: no action in this trace failed',
  [TRACE_OUTCOME.FAILED]: 'Failed: an action in this trace failed',
  [TRACE_OUTCOME.UNKNOWN]: 'Outcome unknown: this trace records no actions'
}

const CARD_STATES = [
  { status: 'passed', label: 'passed' },
  { status: 'failed', label: 'failed' },
  { status: 'unreadable', label: 'unreadable' },
  { status: 'idle', label: 'unknown' }
] as const

const STATUS_LABEL = {
  running: '',
  failed: 'Failed',
  passed: 'Passed',
  idle: 'Outcome unknown'
}

const STATUS_COLOR = {
  running: 'var(--vscode-charts-blue)',
  failed: 'var(--vscode-charts-red)',
  passed: 'var(--vscode-charts-green)',
  idle: 'var(--vscode-descriptionForeground)'
}

function iconOf(entry: TraceRunEntry): StateIconKind {
  if (entry.status === 'pending') {
    return 'running'
  }
  return entry.status === 'error'
    ? 'unreadable'
    : OUTCOME_ICON[entry.summary.outcome]
}

function nameOf(entry: TraceRunEntry): string {
  return traceName(
    recordedAt(entry) ?? entry.label,
    entry.status === 'ready' ? entry.summary : undefined
  )
}

/** A zip named by its session alone, which tells nobody which run it was. */
const SESSION_FILE = /(^|\/)trace-[\da-f-]{16,}\.zip$/i

function recordedAt(entry: TraceRunEntry): string | undefined {
  return entry.status === 'ready' && SESSION_FILE.test(entry.path)
    ? new Date(entry.summary.startTime).toLocaleString([], {
        dateStyle: 'medium',
        timeStyle: 'medium'
      })
    : undefined
}

/** What sets each trace apart under its name: its suite, or when another trace has the same name and suite, when it was recorded or its own part of the path. Nothing when its name is enough. */
function detailsOf(
  entries: readonly TraceRunEntry[]
): Map<TraceRunEntry, string | undefined> {
  const titleOf = (entry: TraceRunEntry) =>
    JSON.stringify([nameOf(entry), suiteOf(entry)])
  const uses = new Map<string, number>()
  for (const title of entries.map(titleOf)) {
    uses.set(title, (uses.get(title) ?? 0) + 1)
  }
  const ownPath = ownPaths(entries.map(({ path }) => path))
  return new Map(
    entries.map((entry) => [
      entry,
      entry.status === 'error'
        ? `Could not open: ${entry.error}`
        : uses.get(titleOf(entry))! > 1
          ? (recordedAt(entry) ?? ownPath(entry.path))
          : suiteOf(entry) || undefined
    ])
  )
}

function suiteOf(entry: TraceRunEntry): string {
  if (entry.status !== 'ready') {
    return ''
  }
  const { titlePath, tops } = entry.summary
  return tops && tops.length > 1
    ? `and ${tops.length - 1} more`
    : (titlePath?.slice(0, -1).join(' › ') ?? '')
}

function tooltipOf(entry: TraceRunEntry): string {
  if (entry.status === 'pending') {
    return `${entry.path}\nOpening…`
  }
  if (entry.status === 'error') {
    return `${entry.path}\nCould not open: ${entry.error}`
  }
  const title = entry.summary.titlePath?.join(' › ') ?? entry.label
  return `${title}\n${entry.path}\n${OUTCOME_NOTE[entry.summary.outcome]}`
}

/** The traces of an opened run; picking a row plays it, and the trace playing lists its actions under its row. */
@customElement('wdio-devtools-trace-run-list')
export class DevtoolsTraceRunList extends Element {
  @property({ attribute: false }) entries: readonly TraceRunEntry[] = []
  @property({ type: Number }) selectedId?: number

  static styles = [
    ...Element.styles,
    STATE_ICON_STYLES,
    RUN_CARD_STYLES,
    css`
      :host {
        flex-shrink: 0;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        min-width: 0;
        overflow: hidden;
        color: var(--vscode-foreground);
      }

      .summary {
        color: var(--vscode-descriptionForeground);
      }

      .trace[aria-current='true'] {
        background: linear-gradient(var(--raised) 0 0)
          var(--vscode-sideBar-background);
        /* Pinned while its actions scroll under it, so they always name their trace. */
        position: sticky;
        top: 0;
        z-index: 9;
        min-height: ${TRACE_ROW_HEIGHT}px;
      }

      .step {
        color: var(--vscode-descriptionForeground);
      }
      .step[aria-disabled='true'] {
        opacity: 0.4;
        cursor: default;
      }

      .trace[aria-disabled='true'] {
        cursor: default;
      }

      .trace:focus-visible {
        outline: 1px solid var(--accent);
        outline-offset: -1px;
      }

      .name,
      .detail {
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        line-height: 18px;
      }

      .trace[aria-current='true'] .name {
        font-weight: 600;
      }

      .time {
        flex: none;
        line-height: 18px;
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        color: var(--vscode-descriptionForeground);
      }

      .detail {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
      }
    `,
    traceListSkin
  ]

  @state() private shown: StateIconKind | null = null

  readonly rowFocus = new RowFocus(this, () => 'ul')

  #card() {
    const total = this.entries.length
    const count = (kind: StateIconKind) =>
      this.entries.filter((entry) => iconOf(entry) === kind).length
    const tally = CARD_STATES.map((state) => ({
      ...state,
      count: count(state.status)
    }))
    const pending = count('running')
    const failed = count('failed') + count('unreadable')
    const settled = count('passed') ? 'passed' : 'idle'
    const status = pending ? 'running' : failed ? 'failed' : settled
    this.dataset.status = status
    this.style.setProperty('--status', STATUS_COLOR[status])
    return renderRunCard({
      label: pending
        ? `Opening ${total - pending + 1} of ${total}`
        : STATUS_LABEL[status],
      count: html`<b>${count('passed')}</b>/${total} passed`,
      segments: tally,
      total,
      chips: tally
        .filter((state) => state.count)
        .map(({ status: kind, label, count: n }) => ({
          status: kind,
          label: `${n} ${label}`,
          pressed: this.shown === kind,
          toggle: () => (this.shown = this.shown === kind ? null : kind)
        }))
    })
  }

  /** The rows listed: those of the state picked on the card, and always the trace playing. */
  get #listed(): readonly TraceRunEntry[] {
    const picked =
      this.shown && this.entries.some((e) => iconOf(e) === this.shown)
    return picked
      ? this.entries.filter(
          (e) => iconOf(e) === this.shown || e.id === this.selectedId
        )
      : this.entries
  }

  /** The traces that can be played, in list order: the ones previous and next step through. */
  get #playable(): TraceRunEntry[] {
    return this.#listed.filter((entry) => entry.status === 'ready')
  }

  /** The trace last picked, which plays only once it has loaded: steps count from it, so two quick clicks move two. */
  #picked?: number

  #details = new Map<TraceRunEntry, string | undefined>()

  protected willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('entries')) {
      this.#details = detailsOf(this.entries)
    }
    if (changed.has('selectedId')) {
      this.#picked = undefined
    }
  }

  #step(by: -1 | 1) {
    const playable = this.#playable
    const from = this.#picked ?? this.selectedId
    const at = playable.findIndex((entry) => entry.id === from)
    const next = playable[at + by]
    if (next) {
      this.#select(next)
    }
  }

  #renderStepper() {
    const playable = this.#playable
    const at = playable.findIndex((entry) => entry.id === this.selectedId)
    if (at === -1 || playable.length < 2) {
      return nothing
    }
    return html`<nav
      class="flex items-center gap-1 mt-2 text-xs"
      aria-label="Step through the traces"
    >
      <button
        class="step p-1 rounded hover:bg-toolbarHoverBackground"
        title="Previous trace"
        aria-label="Previous trace"
        aria-disabled=${at === 0 ? 'true' : 'false'}
        @click=${() => this.#step(-1)}
      >
        <icon-mdi-chevron-left></icon-mdi-chevron-left>
      </button>
      <span class="summary" aria-live="polite"
        >Trace ${at + 1} of ${playable.length}</span
      >
      <button
        class="step p-1 rounded hover:bg-toolbarHoverBackground"
        title="Next trace"
        aria-label="Next trace"
        aria-disabled=${at === playable.length - 1 ? 'true' : 'false'}
        @click=${() => this.#step(1)}
      >
        <icon-mdi-chevron-right></icon-mdi-chevron-right>
      </button>
    </nav>`
  }

  #select(entry: TraceRunEntry) {
    if (entry.status !== 'ready') {
      return
    }
    this.#picked = entry.id
    this.dispatchEvent(
      new CustomEvent<number>(TRACE_RUN_SELECT_EVENT, {
        detail: entry.id,
        bubbles: true,
        composed: true
      })
    )
  }

  // Handled here so Space picks a row instead of reaching the player's play/pause.
  #onKeyDown(event: KeyboardEvent, entry: TraceRunEntry) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      this.#select(entry)
    }
  }

  #row(entry: TraceRunEntry) {
    const icon = iconOf(entry)
    const playing = entry.id === this.selectedId
    const detail = this.#details.get(entry)
    return html`<li>
      <button
        data-row
        tabindex="-1"
        class="trace flex w-full items-center gap-2 text-left text-sm rounded-lg my-0.5 px-2 py-1 cursor-pointer hover:bg-toolbarHoverBackground"
        aria-current="${playing ? 'true' : 'false'}"
        aria-disabled="${entry.status === 'ready' ? 'false' : 'true'}"
        title="${tooltipOf(entry)}"
        @click="${() => this.#select(entry)}"
        @keydown="${(event: KeyboardEvent) => this.#onKeyDown(event, entry)}"
      >
        ${stateIcon(icon)}
        <span class="min-w-0 flex-1">
          <span class="name ${icon}">${nameOf(entry)}</span>
          ${detail ? html`<span class="detail">${detail}</span>` : nothing}
        </span>
        ${
          entry.status === 'ready'
            ? html`<span class="time"
                >${formatDuration(entry.summary.duration)}</span
              >`
            : nothing
        }
      </button>
      ${
        playing
          ? // The trace's own row takes the first pinned slot, so its tree gets the other two.
            html`<wdio-devtools-actions
              .pinOffset=${TRACE_ROW_HEIGHT}
              .pinnedRows=${2}
              .underTest=${true}
            ></wdio-devtools-actions>`
          : nothing
      }
    </li>`
  }

  render() {
    if (!this.entries.length) {
      return nothing
    }
    return html`
      <header class="px-3 pt-3 pb-2">
        <h2 class="sr-only">Traces</h2>
        <div role="status">${this.#card()}</div>
        ${this.#renderStepper()}
      </header>
      <ul class="flex-1 min-h-0 overflow-y-auto px-1 pb-2" aria-label="Traces">
        ${this.#listed.map((entry) => this.#row(entry))}
      </ul>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wdio-devtools-trace-run-list': DevtoolsTraceRunList
  }
}
