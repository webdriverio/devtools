import { Element } from '@core/element'
import { html, css, type TemplateResult } from 'lit'
import { property } from 'lit/decorators.js'
import type { CommandLog } from '@wdio/devtools-shared'

import { formatDuration, durationHeat, type DurationHeat } from './duration.js'
import { actionRowSkin } from '../../studio/skins/tree.js'

export type ActionEntry = TraceMutation | CommandLog

/** What a row reports as its identity: an action by reference, a group by key. */
export type RowRevealKey = string | ActionEntry

/** Icon sized to sit inside the `.ic` chip rendered by `iconChip`. */
export const ICON_CLASS = 'w-[15px] h-[15px] block shrink-0'

/** Height of every action row; also the step between pinned group rows. */
export const ACTION_ROW_HEIGHT = 30

const HEAT_CLASS: Record<DurationHeat, string> = {
  fast: 'text-descriptionForeground',
  mid: 'text-chartsYellow',
  slow: 'text-chartsYellow font-semibold'
}

export class ActionItem extends Element {
  /** Gap to the next action (≈ how long this step took) — drives the heat badge. */
  @property({ type: Number })
  duration?: number

  /** Whether this row is the currently selected action. */
  @property({ type: Boolean, reflect: true })
  active = false

  /** Whether this row's command is still executing: its time reads "running" until the finished row replaces it. */
  @property({ type: Boolean, reflect: true })
  running = false

  /** Whether this row's action errored — drives the red row treatment. */
  @property({ type: Boolean, reflect: true })
  failed = false

  /** Whether this row shows its label in full. Owned by the list, which keeps
   *  exactly one row revealed; `active` can't drive it because the player clock
   *  marks the action at the playhead, expanding rows nobody touched. */
  @property({ type: Boolean, reflect: true })
  revealed = false

  /** Identity this row echoes back on click, for the list to compare. */
  @property({ attribute: false })
  revealKey?: RowRevealKey

  /** Click-only by construction, which is what keeps playback out of it. */
  protected requestReveal() {
    this.dispatchEvent(
      new CustomEvent<RowRevealKey | undefined>('row-reveal', {
        detail: this.revealKey,
        bubbles: true,
        composed: true
      })
    )
  }

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: flex;
        flex-grow: 0;
        width: 100%;
        /* A long run holds thousands of rows; the browser lays out only those near the view. */
        content-visibility: auto;
        contain-intrinsic-block-size: auto ${ACTION_ROW_HEIGHT}px;
      }

      button {
        position: relative;
        /* Same height for every row whether or not it carries an icon chip. */
        min-height: ${ACTION_ROW_HEIGHT}px;
      }

      /* One line per row; clicking a row is what reflows its full text. */
      .label {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        text-align: left;
        padding-right: 8px;
      }
      :host([revealed]) .label {
        white-space: normal;
        overflow-wrap: anywhere;
      }

      .ic {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 22px;
        height: 22px;
        margin: 0 6px 0 4px;
      }

      button {
        border-radius: 8px;
        transition: background-color 0.18s;
      }
      /* A live run's row comes in while it still runs. */
      :host([running]) button {
        animation: arrive 0.28s var(--ease-out);
      }
      @keyframes arrive {
        from {
          opacity: 0;
          transform: translateY(-6px);
        }
      }
      :host([active]) button {
        background: color-mix(in srgb, var(--accent) 16%, transparent);
      }
      :host([failed][active]) button {
        background: color-mix(
          in srgb,
          var(--vscode-charts-red) 16%,
          transparent
        );
      }

      .running-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: currentColor;
        animation: running-pulse 1.2s ease-in-out infinite;
      }
      @keyframes running-pulse {
        0%,
        100% {
          opacity: 1;
        }
        50% {
          opacity: 0.3;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .running-dot {
          animation: none;
        }
      }
    `,
    actionRowSkin
  ]

  /** Wrap an action icon in the chip every row's label starts after. */
  protected iconChip(icon: TemplateResult) {
    return html`<span class="ic">${icon}</span>`
  }

  protected renderTime() {
    if (this.running) {
      return html`
        <span
          class="running text-[10px] flex-none whitespace-nowrap rounded-xl ml-auto px-1.5 py-px font-medium inline-flex items-center gap-1 bg-chartsBlue/10 text-chartsBlue"
          ><i class="running-dot"></i>running</span
        >
      `
    }
    // Show every step (including 0ms gaps between same-timestamp commands) for
    // a consistent column; only the final action has no next-action gap.
    if (this.duration === undefined) {
      return
    }

    const heatCls = HEAT_CLASS[durationHeat(this.duration)]
    return html`
      <span
        class="time text-[11px] tabular-nums flex-none whitespace-nowrap ml-auto px-1 ${heatCls}"
        >${formatDuration(this.duration)}</span
      >
    `
  }
}
