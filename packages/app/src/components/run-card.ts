import { css, html, nothing, type CSSResult, type TemplateResult } from 'lit'

import { runCardSkin } from './studio/skins/tree.js'

/** One chip of a run card's legend: a state to filter the list below by. */
export interface RunCardChip {
  status: string
  label: string
  pressed: boolean
  title?: string
  toggle: () => void
}

export interface RunCard {
  /** What the run came to, beside the dot. */
  label: string
  /** Right of it: how many of how many. */
  count: TemplateResult
  /** Bar segments in order, by state; `total` is the bar's full width. */
  segments: readonly { status: string; count: number }[]
  total: number
  chips?: readonly RunCardChip[]
  /** Under the bar of a run with nothing to filter. */
  note?: string
  footer?: TemplateResult
}

const cardStyles = css`
  .card {
    border-radius: 12px;
    padding: 12px 14px;
    background: var(--raised);
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 0.5rem;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    font-size: 14px;
    font-weight: 600;
    color: var(--status);
  }

  .pill .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--status);
  }

  :host([data-status='running']) .pill .dot {
    animation: pulse 1.6s infinite;
  }

  @keyframes pulse {
    0% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--status) 60%, transparent);
    }
    70% {
      box-shadow: 0 0 0 7px transparent;
    }
    100% {
      box-shadow: 0 0 0 0 transparent;
    }
  }

  .count {
    color: var(--vscode-foreground);
  }
  .count b {
    font-weight: 700;
  }

  .progress {
    display: flex;
    gap: 2px;
    height: 6px;
    border-radius: 999px;
    overflow: hidden;
    background: var(--hairline);
  }
  .progress > span {
    height: 100%;
    border-radius: 2px;
    transition: width 0.5s var(--ease-out);
  }
  .progress > span[style='width:0%'] {
    display: none;
  }
  .seg-passed {
    background: var(--vscode-charts-green);
  }
  .seg-failed {
    background: var(--vscode-charts-red);
  }
  .seg-running {
    background: var(--vscode-charts-blue);
  }

  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 0.875rem;
    margin-top: 0.75rem;
    font-size: 0.85em;
    color: var(--vscode-descriptionForeground);
  }
  .legend button {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0;
    border: none;
    background: none;
    cursor: pointer;
    white-space: nowrap;
    font-size: inherit;
    color: var(--vscode-descriptionForeground);
    transition: color 0.12s;
  }
  .legend button:hover {
    color: var(--vscode-foreground);
  }
  .legend button[aria-pressed='true'] {
    color: var(--accent);
    font-weight: 700;
  }
  .legend i {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: none;
  }
  .legend .passed i {
    background: var(--vscode-charts-green);
  }
  .legend .failed i {
    background: var(--vscode-charts-red);
  }
  .legend .running i {
    background: var(--vscode-charts-blue);
  }
  .legend .skipped i,
  .legend .retried i {
    background: var(--vscode-charts-yellow);
  }
  .seg-unreadable,
  .legend .unreadable i {
    background: var(--vscode-charts-orange);
  }
  .seg-idle,
  .legend .idle i {
    background: var(--vscode-descriptionForeground);
  }
`

/** The host sets `--status` to the run's colour, and `data-status` for the running pulse. */
export const RUN_CARD_STYLES: CSSResult = css`
  ${cardStyles}
  ${runCardSkin}
`

/** Past this many the ticks would be thinner than the gaps between them. */
const MOST_TICKS = 60

export function renderRunCard(card: RunCard): TemplateResult {
  return html`
    <div class="card">
      <div class="row">
        <span class="pill"><span class="dot"></span>${card.label}</span>
        <span class="count">${card.count}</span>
      </div>
      <div
        class="progress"
        style="--ticks:${card.total}"
        ?data-many="${card.total > MOST_TICKS}"
      >
        ${card.segments.map(
          ({ status, count }) =>
            html`<span
              class="seg-${status}"
              style="width:${(count / card.total) * 100}%"
            ></span>`
        )}
      </div>
      <div class="legend">
        ${card.note ?? nothing}
        ${card.chips?.map(
          ({ status, label, pressed, title, toggle }) => html`
            <button
              class="${status}"
              aria-pressed="${pressed}"
              title="${title ?? nothing}"
              @click="${toggle}"
            >
              <i></i>${label}
            </button>
          `
        )}
      </div>
      ${card.footer ?? nothing}
    </div>
  `
}
