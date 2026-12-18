import { Element } from '@core/element'
import { html, css, nothing, type TemplateResult } from 'lit'
import { customElement, property } from 'lit/decorators.js'
import { consume } from '@lit/context'
import type {
  CommandLog,
  Metadata,
  PreservedAttempt
} from '@wdio/devtools-shared'
import { repeat } from 'lit/directives/repeat.js'
import {
  baselineContext,
  commandContext,
  metadataContext,
  mutationContext,
  suiteContext
} from '../../controller/context.js'
import type {
  SuiteStatsFragment,
  TestStatsFragment
} from '../../controller/types.js'
import type {
  TestEntry,
  TestRunDetail,
  TestRunRequest,
  StatusFilterDetail
} from './types.js'
import type { TestStatus } from '@wdio/devtools-shared'
import { getTestEntry } from './test-entry-state.js'
import { entryPassesFilter } from './tree-filter.js'
import {
  getCapabilityWarning,
  getRunAllDisabledReason,
  getRunDisabledReason,
  isRunAll,
  isRunDisabled,
  isRunDisabledDetail
} from './runnerCapabilities.js'
import { RUN_ALL_UID } from './constants.js'
import { COMPARE_TAB, OPEN_DOCK_TAB_EVENT } from '../../controller/constants.js'
import {
  findEntry,
  findRunningUid,
  runDetailOf,
  specFileOf
} from './run-detail.js'
import {
  runPayload,
  TESTS_API,
  type RunnerRequestBody
} from '@wdio/devtools-shared'
import {
  BASELINE_RERUN_EVENT,
  notifyApp,
  preserveRun,
  type BaselineRerunDetail
} from '../../controller/baseline-api.js'
import {
  isNothingToReplay,
  notifyRefusal,
  postToRunner
} from '../../controller/runner-api.js'

import '~icons/mdi/play.js'
import '~icons/mdi/stop.js'
import '~icons/mdi/collapse-all.js'
import '~icons/mdi/expand-all.js'

import './test-suite.js'
import { TreeActions } from './entry-actions-view.js'
import { fileRows, type FileRow } from './file-rows.js'
import {
  entryPinOptions,
  renderPinnedEntries,
  PINNED_ENTRY_STYLES
} from './pinned-entries.js'
import { PinnedRows } from '../pinned-rows-controller.js'
import { STATE_ICON_STYLES } from './state-icon.js'
import { CollapseableEntry } from './collapseableEntry.js'
import { TREE_ROW_HEIGHT } from './test-suite.js'
import { PINNED_ROWS } from '../../controller/constants.js'
import type { DevtoolsSidebarFilter } from './filter.js'

const EXPLORER = 'wdio-devtools-sidebar-explorer'

@customElement(EXPLORER)
export class DevtoolsSidebarExplorer extends CollapseableEntry {
  #query = ''
  #statusFilter: TestStatus | null = null
  #selectedUid?: string
  #autoSelectedUid?: string
  #revealedUid?: string
  #filterListener = this.#filterTests.bind(this)
  #statusFilterListener = this.#applyStatusFilter.bind(this)
  #selectListener = this.#handleSelect.bind(this)
  #runListener = this.#handleTestRun.bind(this)
  #stopListener = this.#handleTestStop.bind(this)
  #preserveRerunListener = this.#handlePreserveAndRerun.bind(this)
  #baselineRerunListener = (event: Event) => this.#handleBaselineRerun(event)

  static styles = [
    ...Element.styles,
    STATE_ICON_STYLES,
    PINNED_ENTRY_STYLES,
    css`
      :host {
        width: 100%;
        display: flex;
        flex-direction: column;
        min-height: 0;
        min-width: 0;
        flex: 1 1 auto;
      }

      header {
        flex: 0 0 auto;
      }

      wdio-test-suite {
        padding: 0 4px 10px 6px;
      }

      /* Only the outermost group scrolls, or rows would pin inside a nested one. Rows scrolled or focused into view stay clear of the pinned ones. */
      wdio-test-suite:not([slot]) {
        scroll-padding-top: ${PINNED_ROWS * TREE_ROW_HEIGHT}px;
        flex: 1 1 auto;
        overflow-y: auto;
        overflow-x: hidden;
        min-height: 0;
      }
    `
  ]

  @consume({ context: suiteContext, subscribe: true })
  @property({ type: Array })
  suites: Record<string, SuiteStatsFragment>[] | undefined = undefined

  @consume({ context: metadataContext, subscribe: true })
  metadata: Metadata | undefined = undefined

  /** The preserved runs, whose last rerun kind (Compare's Replay network / Rerun live) Preserve & Rerun follows. */
  @consume({ context: baselineContext, subscribe: true })
  baselines: Map<string, PreservedAttempt> | undefined = undefined

  /** Every action of the run, each listed under the row of the test that ran it. */
  @consume({ context: commandContext, subscribe: true })
  commands: CommandLog[] | undefined = undefined

  @consume({ context: mutationContext, subscribe: true })
  mutations: TraceMutation[] | undefined = undefined

  #pins = new PinnedRows(
    this,
    entryPinOptions(() => this.renderRoot)
  )

  #treeActions = new TreeActions()

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener('app-test-filter', this.#filterListener)
    window.addEventListener('app-status-filter', this.#statusFilterListener)
    this.addEventListener(
      'app-test-select',
      this.#selectListener as EventListener
    )
    this.addEventListener('app-test-run', this.#runListener as EventListener)
    this.addEventListener('app-test-stop', this.#stopListener as EventListener)
    this.addEventListener(
      'app-test-preserve-rerun',
      this.#preserveRerunListener as EventListener
    )
    window.addEventListener(BASELINE_RERUN_EVENT, this.#baselineRerunListener)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener('app-test-filter', this.#filterListener)
    window.removeEventListener('app-status-filter', this.#statusFilterListener)
    this.removeEventListener(
      'app-test-select',
      this.#selectListener as EventListener
    )
    this.removeEventListener('app-test-run', this.#runListener as EventListener)
    this.removeEventListener(
      'app-test-stop',
      this.#stopListener as EventListener
    )
    this.removeEventListener(
      'app-test-preserve-rerun',
      this.#preserveRerunListener as EventListener
    )
    window.removeEventListener(
      BASELINE_RERUN_EVENT,
      this.#baselineRerunListener
    )
  }

  #filterTests({ detail }: { detail: DevtoolsSidebarFilter }) {
    this.#query = detail.filterQuery
    this.requestUpdate()
  }

  #applyStatusFilter({ detail }: { detail: StatusFilterDetail }) {
    this.#statusFilter = detail.status
    this.requestUpdate()
  }

  #handleSelect(event: CustomEvent<string>) {
    const uid = event.detail
    // Only one row shows its full name at a time: clicking a row folds whichever
    // was open, and clicking the open one folds it. The event is click-only, so
    // the tree auto-selecting the running test never expands anything.
    this.#revealedUid = uid === this.#revealedUid ? undefined : uid
    this.#selectedUid = uid
    this.requestUpdate()
  }

  async #handleTestRun(event: Event) {
    event.stopPropagation()
    const { liveIfNothingToReplay, ...detail } = (
      event as CustomEvent<TestRunRequest>
    ).detail
    if (this.#isRunDisabledDetail(detail)) {
      this.#surfaceCapabilityWarning(detail)
      return
    }

    // Clear execution data before triggering rerun. A replay can still be refused, so its clear is the backend's, sent once it starts.
    if (!detail.replayFrom) {
      this.dispatchEvent(
        new CustomEvent('clear-execution-data', {
          detail: { uid: detail.uid, entryType: detail.entryType },
          bubbles: true,
          composed: true
        })
      )
    }

    // Forward preserveBaseline so the backend knows whether to drop baselines.
    const payload: RunnerRequestBody = {
      ...runPayload(this.metadata, detail, isRunAll(detail)),
      specFile: specFileOf(detail),
      preserveBaseline: detail.preserveBaseline === true
    }
    const refusal = await postToRunner(TESTS_API.run, payload)
    if (liveIfNothingToReplay && isNothingToReplay(refusal)) {
      notifyApp(`${refusal.reason} This rerun reaches the live server instead.`)
      this.#rerunAgainstBaseline(detail, false)
    } else if (refusal) {
      notifyRefusal(refusal)
    }
  }

  async #handleTestStop(event: Event) {
    event.stopPropagation()
    await this.#postToRunnerOrNotify(TESTS_API.stop, {})
  }

  async #handlePreserveAndRerun(event: Event) {
    event.stopPropagation()
    const detail = (event as CustomEvent<TestRunDetail>).detail
    if (this.#isRunDisabledDetail(detail)) {
      this.#surfaceCapabilityWarning(detail)
      return
    }
    // Read before the preserve replaces it: Compare's Rerun live, chosen last, keeps this test's reruns live.
    const previous = this.baselines?.get(detail.uid)
    const replay = previous?.networkReplayed !== false
    // Snapshot the current run BEFORE the rerun clears live data.
    if (!(await preserveRun(detail))) {
      return
    }
    this.#showComparison(detail.uid)
    // Rerun the failure as it happened: with its recorded network, or live when this browser can be served none of it.
    this.#rerunAgainstBaseline(detail, replay, replay)
  }

  /** From Compare: rerun a preserved test against its existing baseline, live or with its recorded network. */
  #handleBaselineRerun = (event: Event): void => {
    const { testUid, replay } = (event as CustomEvent<BaselineRerunDetail>)
      .detail
    const entry = this.suites && findEntry(this.#allEntries(), testUid)
    if (!entry) {
      notifyApp('This test is no longer in the run, so it cannot be rerun.')
      return
    }
    const detail = runDetailOf(entry)
    if (this.#isRunDisabledDetail(detail)) {
      this.#surfaceCapabilityWarning(detail)
      return
    }
    this.#rerunAgainstBaseline(detail, replay, false)
  }

  /** Selects the preserved test, the one Compare renders, and opens Compare as soon as its baseline shows it. */
  #showComparison(uid: string): void {
    this.dispatchEvent(
      new CustomEvent('app-test-select', {
        detail: uid,
        bubbles: true,
        composed: true
      })
    )
    // A select toggles the row's full name, and this one must leave it open.
    this.#revealedUid = uid
    window.dispatchEvent(
      new CustomEvent(OPEN_DOCK_TAB_EVENT, {
        // Keyed to this test: another test's Compare may still be shown until the selection renders.
        detail: { label: COMPARE_TAB, whenMounted: true, key: uid }
      })
    )
  }

  // Flag the rerun so #handleTestRun doesn't wipe the baseline it is compared with.
  #rerunAgainstBaseline(
    detail: TestRunDetail,
    replay: boolean,
    liveIfNothingToReplay = false
  ): void {
    // Set either way: the live fallback is handed the refused replay's detail.
    const replayFrom = replay ? detail.uid : undefined
    this.dispatchEvent(
      new CustomEvent<TestRunRequest>('app-test-run', {
        detail: {
          ...detail,
          preserveBaseline: true,
          replayFrom,
          liveIfNothingToReplay: replay && liveIfNothingToReplay
        },
        bubbles: true,
        composed: true
      })
    )
  }

  async #postToRunnerOrNotify(
    ...args: Parameters<typeof postToRunner>
  ): Promise<void> {
    const refusal = await postToRunner(...args)
    if (refusal) {
      notifyRefusal(refusal)
    }
  }

  #runAllSuites() {
    // Judged against the same capability the control is rendered from, so a
    // dispatch that never went through the disabled button is refused too.
    const detail: TestRunDetail = { uid: RUN_ALL_UID, entryType: 'suite' }
    if (this.#isRunDisabledDetail(detail)) {
      this.#surfaceCapabilityWarning(detail)
      return
    }

    // Clear execution data and mark all tests as running
    this.dispatchEvent(
      new CustomEvent('clear-execution-data', {
        detail,
        bubbles: true,
        composed: true
      })
    )

    void this.#postToRunnerOrNotify(
      TESTS_API.run,
      runPayload(this.metadata, detail, true)
    )
  }

  #stopActiveRun() {
    // Backend ignores the body for /api/tests/stop — sending {} keeps the
    // typed helper happy without changing behavior.
    void this.#postToRunnerOrNotify(TESTS_API.stop, {})
  }

  #getRunAllDisabledReason() {
    return getRunAllDisabledReason(this.metadata)
  }
  #isRunDisabled(entry: TestEntry) {
    return isRunDisabled(this.metadata, entry)
  }
  #isRunDisabledDetail(detail: TestRunDetail) {
    return isRunDisabledDetail(this.metadata, detail)
  }
  #surfaceCapabilityWarning(detail: TestRunDetail) {
    notifyApp(getCapabilityWarning(detail))
  }
  #getRunDisabledReason(entry: TestEntry) {
    return getRunDisabledReason(this.metadata, entry)
  }

  #renderEntry(entry: TestEntry, depth = 0, top?: FileRow): TemplateResult {
    const own = this.#treeActions.row(entry)
    return html`
      <wdio-test-entry
        uid="${entry.uid}"
        state="${entry.state ?? ''}"
        call-source="${entry.callSource || ''}"
        entry-type="${entry.type}"
        spec-file="${entry.specFile || ''}"
        full-title="${entry.fullTitle || ''}"
        label-text="${entry.label}"
        feature-file="${entry.featureFile || ''}"
        feature-line="${entry.featureLine ?? ''}"
        suite-type="${entry.suiteType || ''}"
        ?has-children="${
          (entry.children && entry.children.length > 0) || own.listsActions
        }"
        ?selected="${
          entry.uid === (this.#selectedUid ?? this.#autoSelectedUid)
        }"
        ?revealed="${entry.uid === this.#revealedUid}"
        ?root="${Boolean(top)}"
        ?file-row="${Boolean(top?.file)}"
        .runnable=${!top?.grouping}
        .depth=${depth}
        .meta=${own.meta}
        .runDisabled=${this.#isRunDisabled(entry)}
        .runDisabledReason=${this.#getRunDisabledReason(entry)}
      >
        <label slot="label">${entry.label}</label>
        ${own.before}
        ${
          entry.children && entry.children.length
            ? html`
                <wdio-test-suite slot="children">
                  ${repeat(
                    entry.children,
                    (child) => child.uid,
                    (child) => this.#renderEntry(child, depth + 1)
                  )}
                </wdio-test-suite>
              `
            : nothing
        }
        ${own.after}
      </wdio-test-entry>
    `
  }

  #filterEntry(entry: TestEntry): boolean {
    return entryPassesFilter(entry, this.#query, this.#statusFilter)
  }

  // Every entry, ignoring the filter, so a test hidden by it can still be rerun from Compare.
  #allEntries(): TestEntry[] {
    const roots = (this.suites ?? [])
      .flatMap((s) => Object.values(s))
      .filter((suite) => !suite.parent)
    return roots.map((suite) => getTestEntry(suite, () => true))
  }

  #getTestEntry(entry: TestStatsFragment | SuiteStatsFragment): TestEntry {
    return getTestEntry(entry, this.#filterEntry.bind(this))
  }

  #renderHeaderToolbar() {
    const runAllRefusal = this.#getRunAllDisabledReason()
    const canRunAll = !runAllRefusal
    const runBtnCls = canRunAll
      ? 'hover:bg-toolbarHoverBackground'
      : 'opacity-30 cursor-not-allowed'
    return html`
      <nav class="flex ml-auto gap-0.5 text-[16px] text-descriptionForeground">
        <button
          class="p-1 rounded group ${runBtnCls}"
          ?disabled=${!canRunAll}
          title="${runAllRefusal ?? 'Run all'}"
          @click="${() => this.#runAllSuites()}"
        >
          <icon-mdi-play
            class="${canRunAll ? 'group-hover:text-chartsGreen' : ''}"
          ></icon-mdi-play>
        </button>
        <!-- Not gated on a run capability: those describe what a framework can
             launch, and stopping needs none (see runnerCapabilities.ts). -->
        <button
          class="p-1 rounded group hover:bg-toolbarHoverBackground"
          title="Stop"
          @click="${() => this.#stopActiveRun()}"
        >
          <icon-mdi-stop class="group-hover:text-chartsRed"></icon-mdi-stop>
        </button>
        <button
          class="p-1 rounded hover:bg-toolbarHoverBackground group"
          title="Collapse / expand all"
        >
          ${this.renderCollapseOrExpandIcon('group-hover:text-chartsBlue')}
        </button>
      </nav>
    `
  }

  render() {
    // Until the suites arrive there is no tree; actions already run (a `before` hook's) are still listed.
    if (!this.suites && !this.commands?.length) {
      return
    }
    const registry = this.suites ?? []
    this.#treeActions.update(this.commands, this.mutations, registry, () =>
      this.#allEntries()
    )
    const outside = this.#treeActions.outside()
    const rootSuites = registry
      .flatMap((s) => Object.values(s))
      .filter((suite) => !suite.parent)
    const uniqueSuites = Array.from(
      new Map(rootSuites.map((suite) => [suite.uid, suite])).values()
    )
    const suites = uniqueSuites
      .map(this.#getTestEntry.bind(this))
      .filter(this.#filterEntry.bind(this))
    this.#autoSelectedUid = findRunningUid(suites)
    return html`
      <header class="px-3 py-2 flex shadow-md">
        <h3
          class="flex content-center flex-wrap uppercase font-bold text-[11px] tracking-[0.8px] text-disabledForeground"
        >
          Tests and actions
        </h3>
        ${this.#renderHeaderToolbar()}
      </header>
      <wdio-test-suite>
        ${renderPinnedEntries(this.#pins)} ${outside.above}
        ${
          suites.length
            ? repeat(
                fileRows(suites),
                (row) => row.entry.uid,
                (row) => this.#renderEntry(row.entry, 0, row)
              )
            : html`<div class="text-sm px-4 py-2">
                <p class="text-disabledForeground">No tests to display</p>
              </div>`
        }
        ${outside.below}
      </wdio-test-suite>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [EXPLORER]: DevtoolsSidebarExplorer
  }
}
