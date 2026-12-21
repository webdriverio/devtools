import './tailwind.css'
import { css, html, nothing } from 'lit'
import { customElement, query, state } from 'lit/decorators.js'
import { TraceType, type CommandLog } from '@wdio/devtools-shared'

import { Element } from '@core/element'
import { DataManagerController } from './controller/DataManager.js'
import { TraceOpenController } from './controller/trace-open.js'
import { TraceLinkController } from './controller/trace-link.js'
import { TraceRunController } from './controller/trace-run.js'
import { KeyboardController, KBD } from './controller/keyboard.js'
import { DragController, Direction } from './utils/DragController.js'
import {
  HOSTED_PLAYER,
  TRACE_RUN_SELECT_EVENT,
  SESSION_SELECT_EVENT,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_DEFAULT_WIDTH
} from './controller/constants.js'
import {
  applyDarkMode,
  onThemeChange,
  prefersDarkMode
} from './controller/theme.js'
import { elapsedSince } from './utils/elapsed.js'
import { POPOUT_QUERY } from './components/workbench/compare/constants.js'

import './components/header.js'
import './components/sidebar.js'
import './components/workbench.js'
import './components/onboarding/start.js'
import './components/onboarding/open-trace.js'
import './components/trace-run-list.js'
import './components/placeholder.js'
import './components/workbench/compare.js'
import './components/shortcuts-overlay.js'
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
  #traceRun = new TraceRunController(this, ({ data, archive }) =>
    this.dataManager.loadPlayerData(data, archive)
  )
  #traceLink = new TraceLinkController(this, {
    isPlayer: () => this.dataManager.playerMode,
    isRun: () => this.#traceRun.active
  })
  #traceOpen = HOSTED_PLAYER
    ? new TraceOpenController(
        this,
        {
          one: async (bytes, onPhase) => {
            this.#traceRun.cancelPending()
            await this.dataManager.openTraceArchive(bytes, onPhase)
            this.#traceRun.clear()
          },
          many: (sources) => void this.#traceRun.open(sources)
        },
        () => this.#traceLink.forget()
      )
    : undefined

  @state() showShortcuts = false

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
      }
    })
  }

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
      }
    `
  ]

  #drag = new DragController(this, {
    localStorageKey: 'sidebarWidth',
    minPosition: SIDEBAR_MIN_WIDTH,
    initialPosition: SIDEBAR_DEFAULT_WIDTH,
    getContainerEl: () => this.#getWindow(),
    direction: Direction.horizontal
  })

  @query('section')
  window?: HTMLElement

  @query('section[data-resizer-window]')
  resizerWindow?: HTMLElement

  async #getWindow() {
    await this.updateComplete
    return this.resizerWindow as Element
  }

  /** Timestamp of the command last surfaced via `show-command` — the anchor
   *  for keyboard command navigation in the live dashboard. */
  #activeCommandTs?: number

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
    this.addEventListener(SESSION_SELECT_EVENT, this.#onSessionSelect)
    window.addEventListener('show-command', this.#onShowCommand)
    window.addEventListener(KBD.step, this.#onKbdStep)
    window.addEventListener(KBD.jump, this.#onKbdJump)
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

  disconnectedCallback(): void {
    super.disconnectedCallback()
    this.removeEventListener('app-test-select', this.#onTestSelect)
    this.removeEventListener(TRACE_RUN_SELECT_EVENT, this.#onTraceRunSelect)
    this.removeEventListener(SESSION_SELECT_EVENT, this.#onSessionSelect)
    window.removeEventListener('show-command', this.#onShowCommand)
    window.removeEventListener(KBD.step, this.#onKbdStep)
    window.removeEventListener(KBD.jump, this.#onKbdJump)
  }

  #onTestSelect = (event: Event): void => {
    this.dataManager.setSelectedTestUid((event as CustomEvent<string>).detail)
  }

  #onSessionSelect = (event: Event): void => {
    this.dataManager.setSelectedSession((event as CustomEvent<string>).detail)
  }

  #onTraceRunSelect = (event: CustomEvent<number>): void => {
    void this.#traceRun.select(event.detail)
  }

  #onShowCommand = (event: Event): void => {
    const command = (event as CustomEvent<{ command?: CommandLog }>).detail
      ?.command
    if (command) {
      this.#activeCommandTs = command.timestamp
    }
  }

  /** Commands sorted by time — the dashboard's keyboard-navigable order. */
  get #sortedCommands(): CommandLog[] {
    return [...(this.dataManager.commandsContextProvider.value ?? [])].sort(
      (a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0)
    )
  }

  #selectCommand(command: CommandLog): void {
    this.#activeCommandTs = command.timestamp
    // Timed against the commands, so keyboard selection badges the same offset
    // the actions list shows for a mouse click on the same row.
    window.dispatchEvent(
      new CustomEvent<CommandEventProps>('show-command', {
        detail: {
          command,
          elapsedTime: elapsedSince(this.#sortedCommands, command)
        }
      })
    )
  }

  // In the live dashboard, ←/→ walk the command list (the player's timeline
  // handles these in player mode, so skip there).
  #onKbdStep = (event: Event): void => {
    if (this.dataManager.playerMode) {
      return
    }
    const commands = this.#sortedCommands
    if (!commands.length) {
      return
    }
    const dir = (event as CustomEvent<{ dir: -1 | 1 }>).detail.dir
    let index = commands.findIndex((c) => c.timestamp === this.#activeCommandTs)
    if (index === -1) {
      index = dir > 0 ? -1 : commands.length
    }
    const next = Math.min(commands.length - 1, Math.max(0, index + dir))
    this.#selectCommand(commands[next])
  }

  #onKbdJump = (event: Event): void => {
    if (this.dataManager.playerMode) {
      return
    }
    const commands = this.#sortedCommands
    if (!commands.length) {
      return
    }
    const to = (event as CustomEvent<{ to: 'start' | 'end' }>).detail.to
    this.#selectCommand(
      to === 'end' ? commands[commands.length - 1] : commands[0]
    )
  }

  render() {
    if (this.#popoutMode) {
      return html`
        <wdio-devtools-compare style="flex:1 1 auto;"></wdio-devtools-compare>
      `
    }
    return html`
      <wdio-devtools-header></wdio-devtools-header>
      ${this.#mainContent()}
      <wdio-devtools-shortcuts
        .open="${this.showShortcuts}"
        .playerMode="${this.dataManager.playerMode}"
        @close="${() => (this.showShortcuts = false)}"
      ></wdio-devtools-shortcuts>
    `
  }

  #clearExecutionData({
    detail
  }: {
    detail?: { uid?: string; entryType?: 'suite' | 'test' }
  }) {
    this.dataManager.clearExecutionData(detail?.uid, detail?.entryType)
  }

  #traceOpenBanner() {
    const error = this.#traceOpen?.error ?? this.#traceRun.error
    if (!error) {
      return nothing
    }
    return html`<div
      role="alert"
      class="absolute top-2 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-3 py-2 rounded border shadow"
      style="background: var(--vscode-editor-background); border-color: var(--vscode-charts-red); color: var(--vscode-charts-red);"
    >
      <span>${error}</span>
      <button
        aria-label="Dismiss"
        @click="${() => {
          this.#traceOpen?.dismissError()
          this.#traceRun.dismissError()
        }}"
      >
        ✕
      </button>
    </div>`
  }

  #runPane() {
    const run = this.#traceRun
    if (run.selectedId !== undefined) {
      return html`<wdio-devtools-workbench
        class="basis-auto"
        .playerMode="${true}"
      ></wdio-devtools-workbench>`
    }
    if (run.loading) {
      return html`<wdio-devtools-placeholder
        class="flex-1"
      ></wdio-devtools-placeholder>`
    }
    return html`<wdio-devtools-placeholder
      class="flex-1"
      heading="None of these traces could be opened"
      description="Each row says why."
    ></wdio-devtools-placeholder>`
  }

  // Several traces opened together: their list where a live run's tree would be.
  #runContent() {
    return html`
      <section
        data-resizer-window
        class="flex h-[calc(100%-40px)] w-full relative"
      >
        <wdio-devtools-trace-run-list
          style="${this.#drag?.getPosition()}"
          .entries="${this.#traceRun.ordered}"
          .selectedId="${this.#traceRun.selectedId}"
        ></wdio-devtools-trace-run-list>
        ${this.#drag.getSlider('z-10 h-full')} ${this.#runPane()}
        ${this.#traceOpenBanner()}
      </section>
    `
  }

  #mainContent() {
    const traceOpen = this.#traceOpen
    const landing = (busy: boolean) =>
      html`<wdio-devtools-open-trace
        .busy="${busy}"
        .phase="${traceOpen?.phase}"
        .error="${traceOpen?.error}"
      ></wdio-devtools-open-trace>`
    if (traceOpen?.opening) {
      return landing(true)
    }
    if (this.#traceRun.active) {
      return this.#runContent()
    }
    // Once a trace is loaded, a failed open keeps it and reports in a banner.
    if (traceOpen && !this.dataManager.hasConnection) {
      return landing(false)
    }
    if (!this.dataManager.hasConnection) {
      return html`<wdio-devtools-start></wdio-devtools-start>`
    }

    return html`
      <section
        data-resizer-window
        class="flex h-[calc(100%-40px)] w-full relative"
      >
        ${
          // Only render the test-suite sidebar (and its resize slider) for a
          // live testrunner session. The player has no run/rerun affordances,
          // so the tree is dead weight even for testrunner-captured zips.
          !this.dataManager.playerMode &&
          this.dataManager.traceType === TraceType.Testrunner
            ? html`<wdio-devtools-sidebar
                  style="${this.#drag?.getPosition()}"
                ></wdio-devtools-sidebar>
                ${this.#drag.getSlider('z-10 h-full')}`
            : nothing
        }
        <wdio-devtools-workbench
          class="basis-auto"
          .playerMode="${this.dataManager.playerMode}"
        ></wdio-devtools-workbench>
        ${this.#traceOpenBanner()}
        <wdio-devtools-app-notice></wdio-devtools-app-notice>
      </section>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wdio-devtools': WebdriverIODevtoolsApplication
  }
}
