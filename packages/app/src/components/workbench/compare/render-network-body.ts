import { html, nothing } from 'lit'

import { MAX_BODY_LINES, MAX_LINE_CHARS } from './constants.js'
import { bodyCarries } from './failure-value.js'
import { bodyLines, changedLines } from './network-body.js'
import type { CompareSide, NetworkComparison } from './types.js'

function shownLine(line: string): string {
  return line.length > MAX_LINE_CHARS
    ? `${line.slice(0, MAX_LINE_CHARS)}…`
    : line
}

function lineClass(
  line: string,
  changed: boolean,
  failureValue: string | undefined
): string {
  const carries = failureValue !== undefined && bodyCarries(line, failureValue)
  return ['net-line', changed && 'changed', carries && 'carries']
    .filter(Boolean)
    .join(' ')
}

function renderBody(
  own: string[] | undefined,
  other: string[] | undefined,
  failureValue: string | undefined
) {
  if (!own) {
    return html`<div class="net-body empty">No response body recorded</div>`
  }
  const changed = other ? changedLines(own, other) : new Set<number>()
  const lines = own
    .slice(0, MAX_BODY_LINES)
    .map(
      (line, index) =>
        html`<span class=${lineClass(line, changed.has(index), failureValue)}
          >${shownLine(line)}</span
        >`
    )
  const more =
    own.length > MAX_BODY_LINES
      ? html`<span class="net-line more"
          >${own.length - MAX_BODY_LINES} more lines</span
        >`
      : nothing
  return html`<pre class="net-body">${lines}${more}</pre>`
}

/** Both runs' response bodies, side by side in the columns' order, with the lines that differ marked. */
export function renderNetworkBodies(
  comparison: NetworkComparison,
  columns: readonly [CompareSide, CompareSide],
  failureValue: string | undefined
) {
  const lines = {
    baseline: bodyLines(comparison.baseline?.request.responseBody),
    latest: bodyLines(comparison.latest?.request.responseBody)
  }
  const [left, right] = columns
  return html`<div class="net-bodies">
    ${renderBody(lines[left], lines[right], failureValue)}
    ${renderBody(lines[right], lines[left], failureValue)}
  </div>`
}
