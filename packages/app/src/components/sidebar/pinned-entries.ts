// The test tree's pinned rows: the file, suites and test holding the rows in
// view, drawn over the top of the tree; the outer ones fold into one row past three.

import { css, html, nothing } from 'lit'

import { foldChain, type PinCandidate } from '../../utils/pinned-rows.js'
import type {
  PinnedRows,
  PinnedRowsOptions
} from '../pinned-rows-controller.js'
import {
  ROW_END_STYLES,
  TREE_ROW_HEIGHT,
  type ExplorerTestEntry
} from './test-suite.js'
import { PINNED_ROWS } from '../../controller/constants.js'

import '~icons/mdi/menu-down.js'
import '~icons/mdi/file-code-outline.js'

export type EntryPin = PinCandidate & { el: ExplorerTestEntry }

/** Every tree row under `root` whose children show, measured now: only those hold rows to pin over. */
export function entryPins(root: ParentNode): EntryPin[] {
  return [...root.querySelectorAll<ExplorerTestEntry>('wdio-test-entry')]
    .filter((el) => el.hasChildren && !el.isCollapsed)
    .map((el) => {
      const box = el.getBoundingClientRect()
      const row = el.shadowRoot?.querySelector('.row')?.getBoundingClientRect()
      return {
        el,
        top: box.top,
        bottom: box.bottom,
        rowTop: row?.top ?? box.top,
        depth: el.depth
      }
    })
}

/** How the tree's rows pin: over its outermost group, which is what scrolls. */
export const entryPinOptions = (
  root: () => ParentNode | undefined
): PinnedRowsOptions<EntryPin> => ({
  scroller: () =>
    root()?.querySelector<HTMLElement>('wdio-test-suite:not([slot])') ??
    undefined,
  candidates: () => {
    const tree = root()
    return tree ? entryPins(tree) : []
  },
  // What its copy shows is in it, or the copy would keep the row's last state.
  key: ({ el }) =>
    `${el.uid} ${el.state} ${el.progress} ${el.meta} ${el.selected} ${el.runDisabled}`,
  rowHeight: TREE_ROW_HEIGHT,
  maxRows: () => PINNED_ROWS,
  focus: (pin) =>
    pin.el.shadowRoot
      ?.querySelector<HTMLElement>('.row-label')
      ?.focus({ preventScroll: true })
})

const iconOf = (el: ExplorerTestEntry) => {
  if (el.fileRow) {
    return html`<icon-mdi-file-code-outline
      class="file-icon"
    ></icon-mdi-file-code-outline>`
  }
  return el.root ? nothing : el.testStateIcon
}

/** The pinned rows, each a copy of its row: its name scrolls the tree back to it, and it has the same buttons. */
export function renderPinnedEntries(pins: PinnedRows<EntryPin>) {
  const { folded, rest } = foldChain(pins.chain, PINNED_ROWS)
  const rows = [...(folded.length ? [folded] : []), ...rest.map((p) => [p])]
  if (!rows.length) {
    return nothing
  }
  return html`<div class="pin-anchor">
    <nav class="pinned" aria-label="Rows holding the actions in view">
      ${rows.map((group, slot) => {
        const pin = group[group.length - 1]
        const { el } = pin
        const label = group.map((pin) => pin.el.labelText ?? '').join('  ›  ')
        const code = group.length === 1 && group[0].el.fileRow
        return html`<div
          class="pinned-row group/sidebar"
          style="--slot: ${slot}"
          ?data-selected=${el.selected}
        >
          <button
            class="pinned-go"
            tabindex="-1"
            title="Go to ${label}"
            @click=${() => pins.jump(pin)}
          >
            <icon-mdi-menu-down class="chevron"></icon-mdi-menu-down>
            ${iconOf(group[0].el)}
            <span class="pinned-label ${code ? 'code' : ''}">${label}</span>
          </button>
          ${el.meta ? html`<span class="meta">${el.meta}</span>` : nothing}
          ${el.renderToolbar(() => {
            pins.jump(pin)
            el.toggle()
          })}
        </div>`
      })}
    </nav>
  </div>`
}

export const PINNED_ENTRY_STYLES = css`
  ${ROW_END_STYLES}
  /* Zero height and sticky: it rides the top of the scrolled tree without taking room in it. */
  .pin-anchor {
    position: sticky;
    top: 0;
    height: 0;
    z-index: 40;
  }
  .pinned {
    position: absolute;
    top: 0;
    left: -6px;
    right: -4px;
    background: var(--vscode-sideBar-background);
    border-bottom: 1px solid var(--vscode-panel-border);
    box-shadow: 0 6px 8px -6px rgba(0, 0, 0, 0.35);
  }
  .pinned-row {
    position: relative;
    display: flex;
    align-items: center;
    height: ${TREE_ROW_HEIGHT}px;
    padding: 0 4px 0 calc(17px + var(--slot) * 17px);
    background-color: var(--vscode-sideBar-background);
  }
  .pinned-row:hover {
    background-image: linear-gradient(
      var(--vscode-toolbar-hoverBackground) 0 0
    );
  }
  .pinned-row[data-selected] {
    background-image: linear-gradient(var(--raised) 0 0);
  }
  .pinned-row:not(:hover, :focus-within) .row-actions {
    visibility: hidden;
  }
  .pinned-row:focus-within .row-actions {
    opacity: 1;
  }
  .pinned-go {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    height: 100%;
    font-size: 12.5px;
    color: var(--vscode-foreground);
    text-align: left;
    cursor: pointer;
  }
  .pinned-row .chevron {
    flex: none;
    font-size: 11px;
    color: var(--vscode-disabledForeground);
  }
  .pinned-row .file-icon {
    flex: none;
    width: 15px;
    height: 18px;
    color: var(--vscode-descriptionForeground);
  }
  .pinned-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pinned-label.code {
    font-family: var(--vscode-editor-font-family, monospace);
  }
`
