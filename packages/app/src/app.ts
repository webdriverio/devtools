import './tailwind.css'
import { css, html, nothing, type TemplateResult } from 'lit'
import { customElement, query, state } from 'lit/decorators.js'
import { failedCommands, TraceType } from '@wdio/devtools-shared'

import { Element } from '@core/element'
import { DataManagerController } from './controller/DataManager.js'
import { readTraceArchive } from './controller/trace-archive.js'
import { TraceOpenController } from './controller/trace-open.js'
import { TraceLinkController } from './controller/trace-link.js'
import { TraceRunController } from './controller/trace-run.js'
import { KeyboardController } from './controller/keyboard.js'
import {
  HOSTED_PLAYER,
  OPEN_SEARCH_EVENT,
  SHOW_SHORTCUTS_EVENT,
  TRACE_RUN_SELECT_EVENT
} from './controller/constants.js'
import {
  applyDarkMode,
  onThemeChange,
  prefersDarkMode
} from './controller/theme.js'
import { searchViews } from './components/search/search-views.js'
import type { DevtoolsSearch } from './components/search/search-palette.js'
import { crossfade } from './utils/crossfade.js'
import { FULL_BAR_MS } from './components/progress-button.js'
import { POPOUT_QUERY } from './components/workbench/compare/constants.js'

import './components/header.js'
import './components/studio/studio.js'
import './components/onboarding/start.js'
import './components/onboarding/open-trace.js'
import { openError } from './components/onboarding/open-error.js'
import './components/trace-run-list.js'
import './components/placeholder.js'
import './components/workbench/compare.js'
import './components/shortcuts-overlay.js'
import './components/search/search-palette.js'
import './components/app-notice.js'

// Bootstrap the dark-mode class on <body> before the first render so popout
// windows (which don't render the header) still get themed consistently with
// the main dashboard. The header owns the toggle; `controller/theme` owns what
// "dark" resolves to and every source that can change it, so the document and
// the header's icon follow one answer instead of two.
applyDarkMode(prefersDarkMode())
onThemeChange(applyDarkMode)

@customElement('wdio-devtools')
export class WebdriverIODevtoolsApplication extends Element {
  dataManager = new DataManagerController(this)
  #traceRun = new TraceRunController(this, async ({ data, archive }) => {
    await crossfade(() => this.dataManager.loadPlayerData(data, archive))
    this.#traceLink.tracePicked()
  })
  #traceLink = new TraceLinkController(this, {
    isPlayer: () => this.dataManager.playerMode,
    isRun: () => this.#traceRun.active,
    hasFailure: () =>
      failedCommands(this.dataManager.commandsContextProvider.value ?? [])
        .length > 0
  })
  #traceOpen = HOSTED_PLAYER
    ? new TraceOpenController(
        this,
        {
          one: async (bytes, onPhase, onRead) => {
            this.#traceRun.cancelPending()
            this.#overRun = this.dataManager.hasConnection
            const { data, archive } = await readTraceArchive(bytes, onPhase)
            onRead()
            await this.#fullBar()
            await crossfade(async () => {
              await this.dataManager.loadPlayerData(data, archive)
              this.#traceRun.clear()
              await this.updateComplete
            })
            this.#traceLink.tracePicked()
          },
          many: (sources) => void this.#traceRun.open(sources)
        },
        () => this.#traceLink.forget()
      )
    : undefined

  @state() showShortcuts = false

  /** The skeleton is handing over to the player that took its place. */
  @state() handoff = false
  #waiting = false
  /** A run was on screen as the trace on its way was asked for, so the header's button tells of it. */
  #overRun = false

  constructor() {
    super()
    this.dataManager.onServedRun = (sources) =>
      void this.#traceRun.open(sources)
    // Global keyboard shortcuts — a side-effect controller (hooks window
    // keydown via addController); active in both the player and live dashboard.
    new KeyboardController(this, {
      isPlayer: () => this.dataManager.playerMode,
      toggleHelp: () => {
        this.showShortcuts = !this.showShortcuts
      },
      toggleSearch: this.#toggleSearch
    })
  }

  @query('wdio-devtools-search') search?: DevtoolsSearch

  #toggleSearch = () => this.search?.toggle()
  #showShortcuts = () => (this.showShortcuts = true)

  // Popout mode: when opened via the Compare tab's "↗ Pop out" button the
  // URL carries ?view=compare&uid=<testUid>. The app then renders only the
  // Compare panel full-viewport (no header, no sidebar, no workbench tabs).
  #popoutMode =
    new URLSearchParams(window.location.search).get(POPOUT_QUERY.viewKey) ===
    POPOUT_QUERY.viewValue
  #popoutUid =
    new URLSearchParams(window.location.search).get(POPOUT_QUERY.uidKey) ||
    undefined

  static styles = [
    ...Element.styles,
    css`
      :host {
        display: flex;
        width: 100%;
        height: 100vh;
        flex-wrap: wrap;
        overflow: hidden;
        background-color: var(--canvas);
      }
    `
  ]

  connectedCallback(): void {
    super.connectedCallback()
    this.addEventListener(
      'clear-execution-data',
      this.#clearExecutionData.bind(this)
    )
    // The sidebar row announces the selection; nothing else forwards it into
    // the context, so without this the selection only ever moved on a preserve
    // or a popout — and the Compare tab, which keys on it, kept showing the
    // previously selected test's baseline after clicking a different test.
    this.addEventListener('app-test-select', this.#onTestSelect)
    this.addEventListener(TRACE_RUN_SELECT_EVENT, this.#onTraceRunSelect)
    window.addEventListener(OPEN_SEARCH_EVENT, this.#toggleSearch)
    window.addEventListener(SHOW_SHORTCUTS_EVENT, this.#showShortcuts)
    if (HOSTED_PLAYER) {
      document.title = 'WebdriverIO Trace Viewer'
    }
    // In popout mode, the URL carries the test uid the parent window was
    // viewing. Push it into the context so the Compare component finds the
    // matching baseline as soon as the WS reconnects in this new window.
    if (this.#popoutMode && this.#popoutUid) {
      this.dataManager.setSelectedTestUid(this.#popoutUid)
    }
  }

  /** One trace is on its way that nothing on this page was pressed for: named by the address, or served by `show-trace`. */
  get #openingOne(): boolean {
    const { playerMode, hasConnection } = this.dataManager
    return (
      this.#traceOpen?.linked ??
      (playerMode && !hasConnection && !this.#traceRun.active)
    )
  }

  protected willUpdate(): void {
    const waiting =
      this.#openingOne ||
      this.#traceRun.awaitingFirst ||
      this.dataManager.connecting
    if (this.#waiting && !waiting) {
      this.handoff = this.dataManager.hasConnection
    }
    this.#waiting = waiting
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    this.removeEventListener('app-test-select', this.#onTestSelect)
    this.removeEventListener(TRACE_RUN_SELECT_EVENT, this.#onTraceRunSelect)
    window.removeEventListener(OPEN_SEARCH_EVENT, this.#toggleSearch)
    window.removeEventListener(SHOW_SHORTCUTS_EVENT, this.#showShortcuts)
  }

  #onTestSelect = (event: Event): void => {
    this.dataManager.setSelectedTestUid((event as CustomEvent<string>).detail)
  }

  #onTraceRunSelect = (event: CustomEvent<number>): void => {
    void this.#traceRun.select(event.detail)
  }

  render() {
    if (this.#popoutMode) {
      return html`
        <wdio-devtools-compare style="flex:1 1 auto;"></wdio-devtools-compare>
      `
    }
    return html`
      <wdio-devtools-header
        role="banner"
        .searchable="${this.dataManager.hasConnection}"
        .opening="${this.#overRun ? this.#traceOpen?.progress : undefined}"
      ></wdio-devtools-header>
      ${this.#mainContent()}
      ${this.dataManager.hasConnection ? this.#searchBox() : nothing}
      <wdio-devtools-shortcuts
        .open="${this.showShortcuts}"
        .playerMode="${this.dataManager.playerMode}"
        @close="${() => (this.showShortcuts = false)}"
      ></wdio-devtools-shortcuts>
    `
  }

  /** The landing's button shows its bar full before the player takes its place; over a run it does so beside the new one. */
  async #fullBar(): Promise<void> {
    if (!this.#overRun && !this.#traceOpen?.linked) {
      await new Promise((resolve) => setTimeout(resolve, FULL_BAR_MS))
    }
  }

  #searchBox() {
    const { playerMode } = this.dataManager
    return html`<wdio-devtools-search
      .views="${searchViews(playerMode)}"
      .traces="${this.#traceRun.entries}"
    ></wdio-devtools-search>`
  }

  #clearExecutionData({
    detail
  }: {
    detail?: { uid?: string; entryType?: 'suite' | 'test' }
  }) {
    this.dataManager.clearExecutionData(detail?.uid, detail?.entryType)
  }

  #traceOpenBanner() {
    return openError(this.#traceOpen?.error ?? this.#traceRun.error, () => {
      this.#traceOpen?.dismissError()
      this.#traceRun.dismissError()
    })
  }

  /** Stands where the run will be while none of its traces is on screen. */
  #noTrace() {
    const run = this.#traceRun
    if (run.awaitingFirst) {
      return html`<wdio-devtools-placeholder
        class="flex-1"
        inside
        layout="studio"
      ></wdio-devtools-placeholder>`
    }
    const readable = run.entries.some(({ status }) => status === 'ready')
    return html`<wdio-devtools-placeholder
      class="flex-1"
      heading="${
        readable ? 'No trace is open' : 'None of these traces could be opened'
      }"
      description="${readable ? 'Pick one from the list.' : 'Each row says why.'}"
    ></wdio-devtools-placeholder>`
  }

  /** The view's own shapes, so nothing jumps when it takes their place. */
  #skeleton() {
    const progress = this.#traceOpen?.progress
    return html`<wdio-devtools-placeholder
      style="height: calc(100% - var(--header-height))"
      layout="studio"
      list
      ?live="${this.dataManager.connecting}"
      .phase="${progress?.label}"
      .share="${progress?.share}"
    ></wdio-devtools-placeholder>`
  }

  #leavingSkeleton() {
    return this.handoff
      ? html`<wdio-devtools-placeholder
          leaving
          layout="studio"
          list
          aria-hidden="true"
          ?live="${!this.dataManager.playerMode}"
          @animationend="${() => (this.handoff = false)}"
        ></wdio-devtools-placeholder>`
      : nothing
  }

  /** Several traces opened together: their list where a live run's tests would be, before one is on screen too. */
  #runContent() {
    const { ordered, selectedId } = this.#traceRun
    const empty = selectedId === undefined
    return this.#main(html`
      <wdio-devtools-studio playerMode listed ?empty="${empty}">
        <wdio-devtools-trace-run-list
          slot="tree"
          .entries="${ordered}"
          .selectedId="${selectedId}"
        ></wdio-devtools-trace-run-list>
        ${empty ? html`<div slot="instead">${this.#noTrace()}</div>` : nothing}
      </wdio-devtools-studio>
    `)
  }

  #main(content: TemplateResult) {
    return html`<section
      role="main"
      class="flex h-[calc(100%-var(--header-height))] w-full relative"
    >
      ${content} ${this.#leavingSkeleton()} ${this.#traceOpenBanner()}
      <wdio-devtools-app-notice></wdio-devtools-app-notice>
    </section>`
  }

  #mainContent() {
    const traceOpen = this.#traceOpen
    if (this.#openingOne || this.dataManager.connecting) {
      return this.#skeleton()
    }
    if (this.#traceRun.active) {
      return this.#runContent()
    }
    // Once a trace is loaded, a failed open keeps it and reports in a banner.
    if (traceOpen && !this.dataManager.hasConnection) {
      return html`<wdio-devtools-open-trace
        .error="${traceOpen.error}"
        .progress="${traceOpen.progress}"
      ></wdio-devtools-open-trace>`
    }
    if (!this.dataManager.hasConnection) {
      return html`<wdio-devtools-start></wdio-devtools-start>`
    }

    // Only a live testrunner session has tests to list; the player's list is of its actions.
    // Until the run says what it is, it is taken for one, so the tree does not push the page aside as it arrives.
    const { playerMode, traceType } = this.dataManager
    return this.#main(html`
      <wdio-devtools-studio
        .playerMode="${playerMode}"
        .hasTests="${!playerMode && traceType !== TraceType.Standalone}"
      ></wdio-devtools-studio>
    `)
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wdio-devtools': WebdriverIODevtoolsApplication
  }
}
