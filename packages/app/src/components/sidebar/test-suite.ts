import { Element } from '@core/element'
import { html, css, nothing } from 'lit'
import { customElement, property } from 'lit/decorators.js'

import { CollapseableEntry } from './collapseableEntry.js'
import type { TestRunDetail, TestStatus } from './types.js'
import { TestState } from './types.js'
import { stateIcon, STATE_ICON_STYLES } from './state-icon.js'
import { ACTION_SHOWN_EVENT } from '../../controller/constants.js'

import '~icons/mdi/menu-down.js'
import '~icons/mdi/play.js'
import '~icons/mdi/stop.js'
import '~icons/mdi/collapse-all.js'
import '~icons/mdi/expand-all.js'
import '~icons/mdi/bug-play.js'
import '~icons/mdi/file-code-outline.js'

const TEST_SUITE = 'wdio-test-suite'

@customElement(TEST_SUITE)
export class ExplorerTestSuite extends Element {
  static styles = [
    ...Element.styles,
    css`
      :host {
        width: 100%;
        height: 100%;
        display: block;
      }
    `
  ]

  render() {
    return html`<slot></slot>`
  }
}

const TEST_ENTRY = 'wdio-test-entry'

/** Compact action button sized to the row's line-height so it never inflates
 *  the row or sits below the title. */
const ACTION_BTN =
  'shrink-0 grid place-items-center w-6 h-[18px] rounded hover:bg-toolbarHoverBackground group/button'
const ACTION_ICON = 'w-[15px] h-[15px]'

/** Height of one tree row, which is also the step between pinned rows. */
export const TREE_ROW_HEIGHT = 30
@customElement(TEST_ENTRY)
export class ExplorerTestEntry extends CollapseableEntry {
  /** Present ⇔ the children are hidden. Reflected so the tree-wide controls in
   *  `CollapseableEntry` can read a row's state straight off the DOM. */
  @property({ type: Boolean, reflect: true, attribute: 'is-collapsed' })
  isCollapsed = false

  @property({ type: String })
  uid?: string

  @property({ type: String })
  state?: TestStatus

  @property({ type: String, attribute: 'call-source' })
  callSource?: string

  @property({ type: String, attribute: 'entry-type' })
  entryType: 'suite' | 'test' = 'suite'

  @property({ type: String, attribute: 'spec-file' })
  specFile?: string

  @property({ type: String, attribute: 'full-title' })
  fullTitle?: string

  @property({ type: String, attribute: 'label-text' })
  labelText?: string

  @property({ type: Boolean, attribute: 'run-disabled' })
  runDisabled = false

  @property({ type: String, attribute: 'run-disabled-reason' })
  runDisabledReason?: string

  @property({ type: String, attribute: 'feature-file' })
  featureFile?: string

  @property({ type: Number, attribute: 'feature-line' })
  featureLine?: number

  @property({ type: String, attribute: 'suite-type' })
  suiteType?: string

  @property({ type: Boolean, attribute: 'has-children' })
  hasChildren = false

  @property({ type: Boolean, reflect: true })
  selected = false

  /** Whether this row shows its name in full. Owned by the explorer, which keeps
   *  exactly one row revealed; `selected` can't drive it because the tree
   *  auto-selects the running test, expanding a row nobody touched. */
  @property({ type: Boolean, reflect: true })
  revealed = false

  @property({ type: Boolean, reflect: true })
  root = false

  /** Nesting level, 0 for a root suite: where the row pins while its children scroll past. */
  @property({ type: Number })
  depth = 0

  /** A spec file's row: a file icon and its name in the code font. */
  @property({ type: Boolean, reflect: true, attribute: 'file-row' })
  fileRow = false

  /** False on a row that only groups others, so it offers no run of its own. */
  @property({ type: Boolean })
  runnable = true

  /** What the row says at its right edge: a test's actions and time, a suite's tally. */
  @property({ type: String })
  meta = ''

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: block;
        font-size: 12.5px;
      }

      /* The label is slotted, so its size must be set on the slotted node
         directly — :host font-size doesn't reach it. */
      ::slotted(label) {
        font-size: 12.5px;
        /* matches the icon box height so the icon aligns with the first line */
        line-height: 18px;
        /* One line per row so every entry in the tree is the same height */
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      /* Clicking a row is the only way to read a name it had to clip. Wrapping
         anywhere because a name can be one unbroken token (a URL) that plain
         wrapping would still clip. */
      :host([revealed]) ::slotted(label) {
        white-space: normal;
        overflow-wrap: anywhere;
      }

      /* Opaque, so the buttons laid over the summary hide it. */
      .row {
        position: relative;
        min-height: ${TREE_ROW_HEIGHT}px;
        background-color: var(--vscode-sideBar-background);
      }
      .row:hover {
        background-image: linear-gradient(
          var(--vscode-toolbar-hoverBackground),
          var(--vscode-toolbar-hoverBackground)
        );
      }

      :host([selected]) .row {
        background-color: color-mix(
          in srgb,
          var(--accent) 14%,
          var(--vscode-sideBar-background)
        );
        box-shadow: inset 2px 0 0 var(--accent);
      }
      /* The buttons sit over the summary at the right, so a row shows one or the other. */
      .row-actions {
        background: inherit;
        padding-left: 4px;
      }
      .row:focus-within .row-actions {
        opacity: 1;
      }
      .file-icon {
        flex: none;
        width: 15px;
        height: 18px;
        color: var(--vscode-descriptionForeground);
      }
      :host([file-row]) ::slotted(label) {
        font-family: var(--vscode-editor-font-family, monospace);
      }
      .meta {
        flex: none;
        padding: 0 6px 0 8px;
        font-size: 11.5px;
        line-height: 18px;
        white-space: nowrap;
        color: var(--vscode-descriptionForeground);
        font-variant-numeric: tabular-nums;
      }
      /* a selected row keeps its action buttons visible without hover */
      :host([selected]) .row-actions {
        opacity: 1;
      }

      :host(:not([has-children])) ::slotted(label) {
        color: var(--vscode-descriptionForeground);
      }
      :host([state='running']) ::slotted(label) {
        color: var(--vscode-charts-blue);
      }
      :host([state='failed']) ::slotted(label) {
        color: var(--vscode-charts-red);
      }
      :host([state='skipped']) ::slotted(label) {
        color: var(--vscode-charts-yellow);
      }
      :host([selected]) ::slotted(label) {
        color: var(--vscode-foreground);
      }
      :host([root]) ::slotted(label) {
        color: var(--vscode-foreground);
        font-weight: 600;
      }
    `,
    STATE_ICON_STYLES
  ]

  // The selected action sits in this row's children: open them, or it is selected out of sight.
  #onActionShown = () => {
    if (this.isCollapsed) {
      this.#toggleEntry()
    }
  }

  connectedCallback(): void {
    super.connectedCallback()
    this.addEventListener(ACTION_SHOWN_EVENT, this.#onActionShown)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    this.removeEventListener(ACTION_SHOWN_EVENT, this.#onActionShown)
  }

  #toggleEntry() {
    // Toggle the attribute, not the property: Lit reflects a property on the
    // next update, but the listeners below read the DOM synchronously.
    this.toggleAttribute('is-collapsed', !this.isCollapsed)
    // The row's own control mirrors its own children, not its descendants'.
    this.allowCollapseAll = !this.isCollapsed
    this.dispatchEvent(
      new CustomEvent('entry-collapse-change', {
        detail: {
          isCollapsed: this.isCollapsed,
          entry: this
        },
        bubbles: true
      })
    )
    this.requestUpdate()
  }

  #viewSource() {
    if (!this.callSource) {
      return
    }
    window.dispatchEvent(
      new CustomEvent('app-source-highlight', {
        detail: this.callSource
      })
    )
  }

  #selectEntry() {
    if (this.uid) {
      this.dispatchEvent(
        new CustomEvent('app-test-select', {
          detail: this.uid,
          bubbles: true,
          composed: true
        })
      )
    }
    this.#viewSource()
  }

  #launchEntry(event: Event, type: 'app-test-run' | 'app-test-preserve-rerun') {
    event.stopPropagation()
    if (!this.uid || this.runDisabled) {
      return
    }
    const detail: TestRunDetail = {
      uid: this.uid,
      entryType: this.entryType,
      specFile: this.specFile,
      fullTitle: this.fullTitle,
      label: this.labelText,
      callSource: this.callSource,
      featureFile: this.featureFile,
      featureLine: this.featureLine,
      suiteType: this.suiteType
    }
    this.dispatchEvent(
      new CustomEvent<TestRunDetail>(type, {
        detail,
        bubbles: true,
        composed: true
      })
    )
  }

  #stopEntry(event: Event) {
    event.stopPropagation()
    // No `runDisabled` guard: stopping is not a launch capability (see
    // #renderRunStopButtons).
    if (!this.uid) {
      return
    }
    const detail: TestRunDetail = {
      uid: this.uid,
      entryType: this.entryType,
      specFile: this.specFile,
      fullTitle: this.fullTitle,
      label: this.labelText,
      callSource: this.callSource
    }
    this.dispatchEvent(
      new CustomEvent<TestRunDetail>('app-test-stop', {
        detail,
        bubbles: true,
        composed: true
      })
    )
  }

  get hasPassed() {
    return this.state === TestState.PASSED
  }
  get hasFailed() {
    return this.state === TestState.FAILED
  }
  get hasSkipped() {
    return this.state === TestState.SKIPPED
  }
  get isRunning() {
    return this.state === TestState.RUNNING
  }
  get testStateIcon() {
    if (this.isRunning) {
      return stateIcon('running')
    }
    if (this.hasPassed) {
      return stateIcon('passed')
    }
    if (this.hasFailed) {
      return stateIcon('failed')
    }
    return stateIcon(this.hasSkipped ? 'skipped' : 'idle')
  }

  #renderStopButton() {
    return html`
      <button
        class="${ACTION_BTN}"
        title="Stop run"
        @click="${(event: Event) => this.#stopEntry(event)}"
      >
        <icon-mdi-stop
          class="${ACTION_ICON} group-hover/button:text-chartsRed"
        ></icon-mdi-stop>
      </button>
    `
  }

  #renderRunButton() {
    const runTooltip = this.runDisabled
      ? this.runDisabledReason ||
        'Single-step execution is controlled by its scenario.'
      : 'Run this entry'
    return html`
      <button
        class="${ACTION_BTN} ${
          this.runDisabled
            ? 'opacity-60 cursor-not-allowed hover:bg-transparent'
            : ''
        }"
        title="${runTooltip}"
        ?disabled=${this.runDisabled}
        @click="${(event: Event) => this.#launchEntry(event, 'app-test-run')}"
      >
        <icon-mdi-play
          class="${ACTION_ICON} ${
            this.runDisabled ? '' : 'group-hover/button:text-chartsGreen'
          }"
        ></icon-mdi-play>
      </button>
    `
  }

  #renderRunStopButtons() {
    // `runDisabled` gates LAUNCHING only: /api/tests/stop takes no body and
    // stops the whole run, so a run in flight is always stoppable.
    if (this.isRunning) {
      return this.#renderStopButton()
    }
    return html`
      ${this.#renderRunButton()}
      ${
        this.hasFailed && !this.runDisabled
          ? html`
              <button
                class="${ACTION_BTN}"
                title="Preserve this failure and rerun it with its recorded network, to compare with it"
                @click="${(event: Event) => this.#launchEntry(event, 'app-test-preserve-rerun')}"
              >
                <icon-mdi-bug-play
                  class="${ACTION_ICON} group-hover/button:text-chartsBlue"
                ></icon-mdi-bug-play>
              </button>
            `
          : nothing
      }
    `
  }

  #renderToolbar(hasNoChildren: boolean) {
    return html`
      <nav
        class="row-actions absolute right-1 top-[6px] flex items-center gap-0.5 transition-opacity opacity-0 group-hover/sidebar:opacity-100"
      >
        ${this.runnable ? this.#renderRunStopButtons() : nothing}
        ${
          !hasNoChildren
            ? html`
                <button
                  class="${ACTION_BTN}"
                  @click="${() => this.#toggleEntry()}"
                >
                  ${this.renderCollapseOrExpandIcon(
                    `${ACTION_ICON} group-hover:text-chartsBlue`
                  )}
                </button>
              `
            : nothing
        }
      </nav>
    `
  }

  render() {
    const hasNoChildren = !this.hasChildren
    const isCollapsed = this.isCollapsed
    return html`
      <section
        class="row flex w-full items-start text-sm group/sidebar rounded-md px-1 py-[6px] cursor-pointer"
      >
        <button
          class="flex-none pointer px-2 h-[18px] flex items-center justify-center ${
            hasNoChildren ? 'hidden' : ''
          }"
          @click="${() => this.#toggleEntry()}"
        >
          <icon-mdi-menu-down
            class="text-[11px] transition-transform block text-disabledForeground ${
              isCollapsed ? '-rotate-90' : ''
            }"
          ></icon-mdi-menu-down>
        </button>
        <span
          class="flex items-start flex-nowrap min-w-0 flex-1 leading-[18px] ${
            hasNoChildren ? 'pl-9' : ''
          }"
          @click="${() => this.#selectEntry()}"
        >
          ${
            this.fileRow
              ? html`<icon-mdi-file-code-outline
                  class="file-icon"
                ></icon-mdi-file-code-outline>`
              : this.root
                ? nothing
                : this.testStateIcon
          }
          <slot name="label" class="mx-2 block min-w-0 flex-1"></slot>
        </span>
        ${this.meta ? html`<span class="meta">${this.meta}</span>` : nothing}
        ${this.#renderToolbar(hasNoChildren)}
      </section>
      <section
        class="ml-3 border-l border-panelBorder pl-1 ${
          !isCollapsed ? '' : 'hidden'
        }"
      >
        <slot name="children"></slot>
      </section>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [TEST_SUITE]: ExplorerTestSuite
    [TEST_ENTRY]: ExplorerTestEntry
  }
}
