import { html, nothing } from 'lit'
import type { CommandLog } from '@wdio/devtools-shared'

import {
  NETWORK_DIFFERENCE_LABEL,
  NETWORK_DIFFERENCE_TITLE,
  REPLAYED_REQUEST_LABEL,
  REPLAYED_REQUEST_TITLE
} from './constants.js'
import type { CompareSide, NetworkComparison, SideRequest } from './types.js'

export interface NetworkSectionInput {
  comparisons: readonly NetworkComparison[]
  /** Left then right, after Swap. */
  columns: readonly [CompareSide, CompareSide]
  commands: Record<CompareSide, readonly CommandLog[]>
  onSelectCommand: (index: number) => void
  /** The toolbar's Differences only: list only the requests that differ, as the steps do. */
  differencesOnly: boolean
}

export function positionLabel(
  side: SideRequest,
  commands: readonly CommandLog[]
): string {
  if (side.finishedBefore === null) {
    return 'never finished'
  }
  const next = commands[side.finishedBefore]
  if (next) {
    return `before ${side.finishedBefore + 1}. ${next.command}`
  }
  const last = commands[commands.length - 1]
  return last ? `after ${commands.length}. ${last.command}` : 'finished'
}

function statusText(side: SideRequest): string {
  const { status, error } = side.request
  if (status !== undefined) {
    return String(status)
  }
  return error ? 'failed' : 'pending'
}

function renderCell(
  side: SideRequest | undefined,
  commands: readonly CommandLog[],
  onSelectCommand: (index: number) => void
) {
  if (!side) {
    return html`<div class="net-cell missing">not requested</div>`
  }
  const position = side.finishedBefore
  const target =
    position === null || commands.length === 0
      ? null
      : Math.min(position, commands.length - 1)
  return html`
    <div class="net-cell">
      <span class="net-status">${statusText(side)}</span>
      ${
        side.request.replayed
          ? html`<span class="marker replayed" title="${REPLAYED_REQUEST_TITLE}"
              >${REPLAYED_REQUEST_LABEL}</span
            >`
          : nothing
      }
      ${
        target === null
          ? html`<span class="net-position"
              >${positionLabel(side, commands)}</span
            >`
          : html`<button
              class="net-position link"
              title="Show this command"
              @click="${() => onSelectCommand(target)}"
            >
              ${positionLabel(side, commands)}
            </button>`
      }
    </div>
  `
}

function renderComparison(
  comparison: NetworkComparison,
  input: NetworkSectionInput
) {
  const [left, right] = input.columns
  return html`
    <div class="net-row" data-network-key="${comparison.key}">
      <div class="net-key">
        <code>${comparison.key}</code>
        ${
          comparison.occurrence > 0
            ? html`<span class="net-occurrence"
                >call ${comparison.occurrence + 1}</span
              >`
            : nothing
        }
        ${comparison.differences.map(
          (d) =>
            html`<span
              class="marker command"
              title="${NETWORK_DIFFERENCE_TITLE[d]}"
              >${NETWORK_DIFFERENCE_LABEL[d]}</span
            >`
        )}
      </div>
      ${renderCell(comparison[left], input.commands[left], input.onSelectCommand)}
      ${renderCell(comparison[right], input.commands[right], input.onSelectCommand)}
    </div>
  `
}

export function renderNetworkSection(input: NetworkSectionInput) {
  if (input.comparisons.length === 0) {
    return nothing
  }
  const differing = input.comparisons.filter((c) => c.differences.length > 0)
  const matching = input.comparisons.length - differing.length
  return html`
    <section class="net-section" aria-label="Network differences">
      <div class="net-head">
        <span class="net-title">Network</span>
        <span class="net-summary"
          >${differing.length} differ · ${matching} match</span
        >
      </div>
      ${(input.differencesOnly ? differing : input.comparisons).map((c) =>
        renderComparison(c, input)
      )}
    </section>
  `
}
