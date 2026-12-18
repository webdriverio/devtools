// The test tree's pinned rows: the file, suites and test holding the rows in
// view, drawn over the top of the tree; the outer ones fold into one row past three.

import { css, html, nothing } from 'lit'

import { foldChain, type PinCandidate } from '../../utils/pinned-rows.js'
import type {
  PinnedRows,
  PinnedRowsOptions
} from '../pinned-rows-controller.js'
import { TREE_ROW_HEIGHT, type ExplorerTestEntry } from './test-suite.js'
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
  key: (pin) => pin.el.uid ?? '',
  rowHeight: TREE_ROW_HEIGHT,
  maxRows: () => PINNED_ROWS,
  focus: (pin) =>
    pin.el.shadowRoot
      ?.querySelector<HTMLElement>('section.row button:not(.hidden)')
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

/** The pinned rows, each a button that scrolls the tree back to the row it stands for. */
export function renderPinnedEntries(pins: PinnedRows<EntryPin>) {
  const { folded, rest } = foldChain(pins.chain, PINNED_ROWS)
  const rows = [...(folded.length ? [folded] : []), ...rest.map((p) => [p])]
  if (!rows.length) {
    return nothing
  }
  return html`<div class="pin-anchor">
    <nav class="pinned" aria-label="Rows holding the actions in view">
      ${rows.map((group, slot) => {
        const label = group.map((pin) => pin.el.labelText ?? '').join('  ›  ')
        const code = group.length === 1 && group[0].el.fileRow
        return html`<button
          class="pinned-row"
          style="padding-left:${17 + slot * 17}px"
          title="Go to ${label}"
          @click=${() => pins.jump(group[group.length - 1])}
        >
          <icon-mdi-menu-down class="chevron"></icon-mdi-menu-down>
          ${iconOf(group[0].el)}
          <span class="pinned-label ${code ? 'code' : ''}">${label}</span>
        </button>`
      })}
    </nav>
  </div>`
}

export const PINNED_ENTRY_STYLES = css`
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
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: ${TREE_ROW_HEIGHT}px;
    padding-right: 8px;
    font-size: 12.5px;
    color: var(--vscode-foreground);
    text-align: left;
    cursor: pointer;
  }
  .pinned-row:hover {
    background: var(--vscode-toolbar-hoverBackground);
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
