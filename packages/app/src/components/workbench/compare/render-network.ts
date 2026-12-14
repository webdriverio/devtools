import { html, nothing } from 'lit'
import type { CommandLog } from '@wdio/devtools-shared'

import {
  ANSWER_RANK_TITLE,
  MAX_MARKER_VALUE_CHARS,
  NETWORK_DIFFERENCE_LABEL,
  NETWORK_DIFFERENCE_TITLE,
  REPLAYED_REQUEST_LABEL,
  REPLAYED_REQUEST_TITLE
} from './constants.js'
import { answerOrderTitle, ordinal } from './answer-order.js'
import { renderNetworkBodies } from './render-network-body.js'
import type { CompareSide, NetworkComparison, SideRequest } from './types.js'

export interface NetworkSectionInput {
  comparisons: readonly NetworkComparison[]
  /** Left then right, after Swap. */
  columns: readonly [CompareSide, CompareSide]
  commands: Record<CompareSide, readonly CommandLog[]>
  onSelectCommand: (index: number) => void
  /** The toolbar's Differences only: list only the requests that differ, as the steps do. */
  differencesOnly: boolean
  /** What the baseline's failed assertion received, marked where a response holds it. */
  failureValue?: string
  /** Rows (by `networkComparisonId`) whose bodies are open. */
  expanded: ReadonlySet<string>
  onToggleBodies: (id: string) => void
}

/** A row's identity across renders: its key and which call of it. */
function networkComparisonId(comparison: NetworkComparison): string {
  return `${comparison.key}#${comparison.occurrence}`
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
  onSelectCommand: (index: number) => void,
  answerRank?: number,
  rankMoved = false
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
        answerRank
          ? html`<span
              class="net-answer-rank ${rankMoved ? 'moved' : ''}"
              title="${ANSWER_RANK_TITLE}"
              >answered ${ordinal(answerRank)}</span
            >`
          : nothing
      }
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

function markerValue(value: string | undefined): string {
  const flat = (value ?? '').replace(/\s+/g, ' ')
  return flat.length > MAX_MARKER_VALUE_CHARS
    ? `${flat.slice(0, MAX_MARKER_VALUE_CHARS)}…`
    : flat
}

function renderMarkers(
  comparison: NetworkComparison,
  input: NetworkSectionInput
) {
  return html`${
    comparison.carriesFailureValue
      ? html`<span
          class="marker error"
          title="The baseline failed on this value, and this response holds it"
          >has "${markerValue(input.failureValue)}"</span
        >`
      : nothing
  }${comparison.differences.map(
    (d) =>
      html`<span
        class="marker command"
        title="${
          d === 'answerOrder' && comparison.answerOrder
            ? answerOrderTitle(
                comparison.answerOrder,
                comparison.latest?.request.replayed === true
              )
            : NETWORK_DIFFERENCE_TITLE[d]
        }"
        >${NETWORK_DIFFERENCE_LABEL[d]}</span
      >`
  )}`
}

function renderComparison(
  comparison: NetworkComparison,
  input: NetworkSectionInput
) {
  const [left, right] = input.columns
  const id = networkComparisonId(comparison)
  const open = input.expanded.has(id)
  const moved = comparison.differences.includes('answerOrder')
  return html`
    <div
      class="net-row ${comparison.carriesFailureValue ? 'carries' : ''}"
      data-network-key="${comparison.key}"
    >
      <button
        class="net-key"
        aria-expanded="${open}"
        title="${open ? 'Hide' : 'Show'} the response bodies"
        @click="${() => input.onToggleBodies(id)}"
      >
        <code>${comparison.key}</code>
        ${
          comparison.host
            ? html`<span class="net-host">${comparison.host}</span>`
            : nothing
        }
        ${
          comparison.occurrence > 0
            ? html`<span class="net-occurrence"
                >call ${comparison.occurrence + 1}</span
              >`
            : nothing
        }
        ${renderMarkers(comparison, input)}
      </button>
      ${renderCell(comparison[left], input.commands[left], input.onSelectCommand, comparison.answerRank?.[left], moved)}
      ${renderCell(comparison[right], input.commands[right], input.onSelectCommand, comparison.answerRank?.[right], moved)}
      ${open ? renderNetworkBodies(comparison, input.columns, input.failureValue) : nothing}
    </div>
  `
}

function summary(comparisons: readonly NetworkComparison[]): string {
  const differing = comparisons.filter((c) => c.differences.length > 0).length
  return `${differing} differ · ${comparisons.length - differing} match`
}

// The response holding the failure's value stays under Differences only: replayed, it matches by design.
function shown(
  comparisons: readonly NetworkComparison[],
  differencesOnly: boolean
): NetworkComparison[] {
  return comparisons.filter(
    (c) => !differencesOnly || c.differences.length > 0 || c.carriesFailureValue
  )
}

/** The page's own requests first; requests to other sites (ads, analytics, fonts) folded below, since they differ on every run. */
export function renderNetworkSection(input: NetworkSectionInput) {
  if (input.comparisons.length === 0) {
    return nothing
  }
  const thirdParty = input.comparisons.filter(
    (c) => c.thirdParty && !c.carriesFailureValue
  )
  const own = input.comparisons.filter((c) => !thirdParty.includes(c))
  return html`
    <section class="net-section" aria-label="Network differences">
      <div class="net-head">
        <span class="net-title">Network</span>
        <span class="net-summary">${summary(own)}</span>
      </div>
      ${shown(own, input.differencesOnly).map((c) => renderComparison(c, input))}
      ${
        thirdParty.length > 0
          ? html`<details class="net-third-party">
              <summary>
                <span class="net-title">Other sites</span>
                <span class="net-summary">${summary(thirdParty)}</span>
              </summary>
              ${shown(thirdParty, input.differencesOnly).map((c) =>
                renderComparison(c, input)
              )}
            </details>`
          : nothing
      }
    </section>
  `
}
