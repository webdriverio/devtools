// The player tree's pinned rows: the suite, test and step holding the actions in
// view, drawn over the top of the tree; the outer ones fold into one row past the slots.

import { css, html, nothing } from 'lit'

import { foldChain, type PinCandidate } from '../../utils/pinned-rows.js'
import type { PinnedRows } from '../pinned-rows-controller.js'
import { ACTION_ROW_HEIGHT } from './actionItems/item.js'

import '~icons/mdi/chevron-down.js'

export type GroupPin = PinCandidate & {
  key: string
  title: string
  failed: boolean
}

/** Every open group under `root`, measured now: only those hold rows to pin over. */
export function groupPins(root: ParentNode): GroupPin[] {
  return [...root.querySelectorAll<HTMLElement>('.group-block')]
    .filter((block) => block.firstElementChild?.hasAttribute('expanded'))
    .map((block) => {
      const box = block.getBoundingClientRect()
      const row = block.firstElementChild?.getBoundingClientRect()
      return {
        key: block.dataset.key ?? '',
        title: block.dataset.title ?? '',
        failed: block.dataset.failed === 'true',
        depth: Number(block.dataset.depth ?? 0),
        top: box.top,
        bottom: box.bottom,
        rowTop: row?.top ?? box.top
      }
    })
}

/** Moves focus to a pinned group's own row. */
export const focusGroup = (root: ParentNode, pin: GroupPin) =>
  [...root.querySelectorAll<HTMLElement>('.group-block')]
    .find((block) => block.dataset.key === pin.key)
    ?.firstElementChild?.shadowRoot?.querySelector<HTMLElement>('button')
    ?.focus({ preventScroll: true })

/** The pinned rows, each a button that scrolls the tree back to the group it stands for. */
export function renderPinnedGroups(
  pins: PinnedRows<GroupPin>,
  maxRows: number,
  offset: number
) {
  const { folded, rest } = foldChain(pins.chain, maxRows)
  const rows = [...(folded.length ? [folded] : []), ...rest.map((p) => [p])]
  if (!rows.length) {
    return nothing
  }
  return html`<div class="pin-anchor" style="top:${offset}px">
    <nav class="pinned" aria-label="Steps holding the actions in view">
      ${rows.map((group, slot) => {
        const title = group.map((pin) => pin.title).join('  ›  ')
        return html`<button
          tabindex="-1"
          class="pinned-row ${group.some((pin) => pin.failed) ? 'failed' : ''}"
          style="padding-left:${4 + slot * 14}px"
          title="Go to ${title}"
          @click=${() => pins.jump(group[group.length - 1])}
        >
          <icon-mdi-chevron-down class="chevron"></icon-mdi-chevron-down>
          <span class="pinned-label">${title}</span>
        </button>`
      })}
    </nav>
  </div>`
}

export const PINNED_GROUP_STYLES = css`
  /* Zero height and sticky: it rides the top of the scrolled list without taking room in it. */
  .pin-anchor {
    position: sticky;
    height: 0;
    z-index: 40;
  }
  .pinned {
    position: absolute;
    top: 0;
    left: -8px;
    right: -8px;
    background: var(--vscode-sideBar-background);
    border-bottom: 1px solid var(--vscode-panel-border);
    box-shadow: 0 6px 8px -6px rgba(0, 0, 0, 0.35);
  }
  .pinned-row {
    display: flex;
    align-items: center;
    width: 100%;
    height: ${ACTION_ROW_HEIGHT}px;
    padding-right: 8px;
    font-size: 12.5px;
    font-weight: 500;
    color: var(--vscode-foreground);
    text-align: left;
    cursor: pointer;
  }
  .pinned-row.failed {
    color: var(--vscode-charts-red);
  }
  .pinned-row:hover {
    background: var(--vscode-toolbar-hoverBackground);
  }
  .pinned-row .chevron {
    flex: none;
    width: 14px;
    height: 14px;
    margin: 0 4px 0 12px;
  }
  .pinned-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`
