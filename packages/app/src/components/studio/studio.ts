import { html, nothing, type PropertyValues } from 'lit'
import { customElement, property, query, state } from 'lit/decorators.js'
import { keyed } from 'lit/directives/keyed.js'

import {
  COMPARE_TAB,
  ERRORS_TAB,
  OPEN_DOCK_TAB_EVENT,
  STUDIO_INSPECTOR_SHARE,
  STUDIO_INSPECTOR_WIDTH,
  STUDIO_PANELS_KEY
} from '../../controller/constants.js'
import { emit, KBD } from '../../controller/keyboard.js'
import { FailureWatch } from '../../controller/failure-watch.js'
import { Direction, DragController } from '../../utils/DragController.js'
import { StudioKeyboard } from './studio-keys.js'
import { StoryView } from './story-view.js'
import type { TransportAction } from './transport.js'
import { phoneScreen } from '../browser/phone-screen.js'
import type { Lane } from './story.js'
import { crumbs, treeButton } from './crumbs.js'
import { deck, failedAgain, inspector, stage, tree } from './studio-parts.js'
import { SMALL_PX, studioStyles } from './studio-styles.js'
import { NARROW_PX } from './tab-rail-styles.js'

const TREE = { least: 240, first: 300, most: 520 }
const INSPECTOR = { least: 340, first: STUDIO_INSPECTOR_WIDTH }
/** With a phone on the stage, which is as narrow as the phone, or its playback, lets it be. */
const PHONE = {
  tree: { share: 0.22, most: 400 },
  inspectorMost: 0.55,
  stage: { live: 480, player: 600 },
  /** What stands over and under the phone, and the room beside it. */
  chrome: 260,
  beside: 60
}
/** The panels while they are wide: the share of the sheet they start with, and what the page keeps. */
const WIDE = { least: 420, share: 0.66, page: 240 }
/** The buttons that start a run. */
const LAUNCHES = ':is(.act, .again button)'
/** With more tests running than this, the light over their names is left out: each one repaints every frame. */
const MOST_SWEPT = 8
/** What the page keeps however wide the inspector is dragged. */
const PAGE_LEAST = 360

/** The dashboard: the tests on the ground, the page on one raised sheet, the panels beside it. */
@customElement('wdio-devtools-studio')
export class DevtoolsStudio extends StoryView {
  static styles = [...StoryView.styles, studioStyles]

  /** Several traces are open: their list is slotted as `tree`. */
  @property({ type: Boolean }) listed = false
  /** No trace is on screen: what is slotted as `instead` is. */
  @property({ type: Boolean }) empty = false

  @query('.row') row?: HTMLElement
  @query('.body') body?: HTMLElement

  /** The panels are open. */
  @state() private panels = false
  /** On a small window: the list of tests lies open over the page. */
  @state() private tests = false
  /** The panels take most of the sheet, for a table or a long line. */
  @state() private wide = false
  /** The panel on show. */
  @state() private panel = ''

  readonly #failures = new FailureWatch()
  readonly #small = window.matchMedia(`(width < ${SMALL_PX}px)`)
  #treeSize = 0
  /** How wide a phone wants the stage; none for a desktop page, which wants all there is. */
  #phoneStage?: number
  #pressed?: HTMLElement

  readonly #treeDrag = new DragController(this, {
    localStorageKey: () =>
      this.#phoneStage ? 'studioTreePhone' : 'studioTree',
    minPosition: TREE.least,
    maxPosition: () =>
      Math.max(
        TREE.least,
        Math.min(TREE.most, window.innerWidth - INSPECTOR.least - PAGE_LEAST)
      ),
    initialPosition: () =>
      this.#phoneStage
        ? Math.max(
            TREE.first,
            Math.min(PHONE.tree.most, window.innerWidth * PHONE.tree.share)
          )
        : TREE.first,
    getContainerEl: () => this.#rendered(() => this.row),
    direction: Direction.horizontal
  })

  readonly #inspectorDrag = new DragController(this, {
    localStorageKey: () =>
      this.#phoneStage ? 'studioInspectorPhone' : 'studioInspector',
    minPosition: INSPECTOR.least,
    maxPosition: () =>
      Math.max(
        INSPECTOR.least,
        window.innerWidth - this.#treeDrag.size - PAGE_LEAST
      ),
    initialPosition: () =>
      Math.max(
        INSPECTOR.first,
        Math.round(window.innerWidth * STUDIO_INSPECTOR_SHARE),
        this.#besidePhone()
      ),
    getContainerEl: () => this.#rendered(() => this.body),
    direction: Direction.horizontal,
    anchor: 'end'
  })

  /** Two runs side by side need more width than one panel, so the wide panels keep a size of their own. */
  readonly #wideDrag = new DragController(this, {
    localStorageKey: 'studioWidePanels',
    minPosition: WIDE.least,
    maxPosition: () =>
      Math.max(WIDE.least, window.innerWidth - this.#treeDrag.size - WIDE.page),
    initialPosition: () =>
      Math.round((window.innerWidth - this.#treeDrag.size) * WIDE.share),
    getContainerEl: () => this.#rendered(() => this.body),
    direction: Direction.horizontal,
    anchor: 'end'
  })

  constructor() {
    super()
    this.panels = localStorage.getItem(STUDIO_PANELS_KEY) !== 'false'
    // In the player the timeline takes the playback keys.
    const live = (run: () => void) => () => {
      if (!this.playerMode) {
        run()
      }
    }
    new StudioKeyboard(this, () => this.playerMode, {
      step: (dir) => live(() => void this.pickNext(dir))(),
      test: (dir) => this.pickTest(dir),
      jump: (to) =>
        live(() =>
          this.pick(to === 'start' ? 0 : this.story.steps.length - 1)
        )(),
      play: live(() => this.togglePlay()),
      speed: (delta) => live(() => this.player.changeSpeed(delta))(),
      close: () => this.#closeTop(),
      failure: () => this.showFailure(),
      panels: () => this.#togglePanels(),
      tests: () => this.#toggleTests(),
      filter: () => this.#findTest()
    })
  }

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener(OPEN_DOCK_TAB_EVENT, this.#onOpenTab)
    this.#small.addEventListener('change', this.#onSmall)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener(OPEN_DOCK_TAB_EVENT, this.#onOpenTab)
    this.#small.removeEventListener('change', this.#onSmall)
  }

  /** What the tree and a stage as wide as its phone leave of the window. */
  #besidePhone(): number {
    return this.#phoneStage
      ? Math.min(
          window.innerWidth * PHONE.inspectorMost,
          window.innerWidth - this.#treeDrag.size - this.#phoneStage
        )
      : 0
  }

  #measurePhoneStage(): number | undefined {
    const screen = phoneScreen(this.metadata)
    return (
      screen &&
      Math.max(
        PHONE.stage[this.playerMode ? 'player' : 'live'],
        (window.innerHeight - PHONE.chrome) * (screen.width / screen.height) +
          PHONE.beside
      )
    )
  }

  async #rendered(find: () => HTMLElement | undefined): Promise<Element> {
    await this.updateComplete
    return find() as Element
  }

  /** A test that was picked before it did anything, or is run again, is still the one on screen. */
  protected get lane(): Lane | undefined {
    return (
      super.lane ??
      this.story.lanes.find(({ uid }) => uid === this.selectedTestUid)
    )
  }

  willUpdate(changed: PropertyValues<this>): void {
    super.willUpdate(changed)
    const phoneStage = this.#measurePhoneStage()
    if (phoneStage !== this.#phoneStage) {
      this.#phoneStage = phoneStage
      this.#treeSize = 0
      this.#treeDrag.refreshBounds()
    }
    const tree = this.#treeDrag.size
    if (tree !== this.#treeSize) {
      this.#treeSize = tree
      this.#inspectorDrag.refreshBounds()
      this.#wideDrag.refreshBounds()
    }
    this.#pressed =
      this.renderRoot.querySelector<HTMLElement>(LAUNCHES + ':focus') ??
      undefined
  }

  protected updated(changed: PropertyValues<this>): void {
    super.updated(changed)
    // What launched a run goes away with it; the keyboard stays where the run is stopped.
    if (this.#pressed && !this.#pressed.isConnected) {
      this.renderRoot
        .querySelector<HTMLElement>('.act:not(.quiet), .open-panels')
        ?.focus()
    }
    // An opened trace shows its failure through its link controller.
    if (
      changed.has('suites') &&
      !this.playerMode &&
      this.#failures.isFirstFailure(this.suites)
    ) {
      emit(OPEN_DOCK_TAB_EVENT, { label: ERRORS_TAB, unasked: true })
    }
  }

  // ---- What stands beside the page

  #togglePanels(): void {
    void this.#handOnFocus('.inspector')
    this.panels = !this.panels
    localStorage.setItem(STUDIO_PANELS_KEY, `${this.panels}`)
  }

  // Asked for by hand, or by a rerun to compare; what a run opens by itself leaves closed panels closed.
  #onOpenTab = (event: Event): void => {
    const { detail } = event as CustomEvent<{
      unasked?: boolean
      linked?: boolean
    }>
    if (!detail.unasked && !detail.linked && !this.panels) {
      this.#togglePanels()
    }
  }

  /** The tree is always there, but on a small window, where it opens over the page. */
  #toggleTests(): void {
    if (!this.#small.matches) {
      emit(KBD.focusFilter)
      return
    }
    void this.#handOnFocus('.tree')
    this.tests = !this.tests
    if (this.tests) {
      void this.#enterTree()
    }
  }

  /** The keyboard goes into the tree that opened: to its filter, where it has one. */
  async #enterTree(): Promise<void> {
    await this.updateComplete
    this.renderRoot.querySelector<HTMLElement>('.tree')?.focus()
    emit(KBD.focusFilter)
  }

  #findTest(): void {
    if (this.#small.matches && !this.tests) {
      this.#toggleTests()
    }
  }

  /** A window that grew has the tree beside the page again. */
  #onSmall = (): void => {
    this.tests = false
  }

  #closeTop(): boolean {
    if (!this.tests) {
      return false
    }
    this.#toggleTests()
    return true
  }

  /** Hands the keyboard on when what is about to close has it. */
  async #handOnFocus(closing: '.tree' | '.inspector'): Promise<void> {
    if (!this.renderRoot.querySelector(`${closing}:focus-within`)) {
      return
    }
    // The caller closes it first.
    await Promise.resolve()
    await this.updateComplete
    this.renderRoot
      .querySelector<HTMLElement>(
        closing === '.tree' ? '.open-tree' : '.open-panels'
      )
      ?.focus()
  }

  #do = ({ detail }: CustomEvent<TransportAction>): void => {
    const actions: Record<TransportAction, () => void> = {
      back: () => void this.pickNext(-1),
      next: () => void this.pickNext(1),
      play: () => this.togglePlay(),
      speed: () => this.cycleSpeed(),
      failure: () => this.showFailure(),
      follow: () => this.toggleFollow()
    }
    actions[detail]()
  }

  // ---- Drawing

  render() {
    return html`
      <div class="row" ?data-tree-open="${this.tests}">
        ${this.#renderTree()}
        <section
          class="sheet"
          data-state="${this.lane?.state ?? nothing}"
          ?inert="${this.tests}"
        >
          ${
            this.empty
              ? html`${treeButton({
                    tests: this.tests,
                    onTree: () => this.#toggleTests()
                  })}<slot name="instead"></slot>`
              : html`${this.#renderCrumbs()} ${this.#renderBody()}`
          }
        </section>
      </div>
      <div class="spoken" role="status">${this.spoken()}</div>
    `
  }

  #renderTree() {
    // A script without a test runner has no tests to list, but its actions.
    const { listed, hasTests, playerMode } = this
    return html`${tree({
        style: this.#treeDrag.getPosition() + this.#sweep(),
        kind: listed ? 'traces' : hasTests ? 'tests' : 'actions',
        playerMode,
        summary: hasTests ? this.#failedAgain() : nothing
      })}
      ${this.#treeDrag.getSlider('tree-grip z-10', 'Resize the list')}
      <button
        class="scrim"
        tabindex="-1"
        aria-label="Close the list"
        @click="${() => this.#toggleTests()}"
      ></button>`
  }

  #sweep(): string {
    const running = this.story.lanes.filter(({ state }) => state === 'running')
    return running.length > MOST_SWEPT ? '; --sweep: none' : ''
  }

  #failedAgain() {
    if (this.running) {
      return nothing
    }
    const requests = this.requestsFor(
      this.story.lanes
        .filter(({ state }) => state === 'failed')
        .map(({ uid }) => uid)
    )
    return failedAgain(requests.length, () => this.launchEach(requests))
  }

  #renderCrumbs() {
    const { lane } = this
    const { lanes } = this.story
    const canRun = lane && this.hasTests && this.canRun(lane.uid)
    return crumbs({
      lane,
      lanes,
      panels: this.panels,
      tests: this.tests,
      running: this.running,
      onTest: (dir) => this.pickTest(dir),
      onTree: () => this.#toggleTests(),
      onPanels: () => this.#togglePanels(),
      ...(canRun
        ? {
            onRun: () => this.launch(lane.uid, 'app-test-run'),
            onCompare: () => this.launch(lane.uid, 'app-test-preserve-rerun')
          }
        : {}),
      ...(this.hasTests ? { onStop: () => this.stopRun() } : {})
    })
  }

  #renderBody() {
    const comparing = this.panel === COMPARE_TAB
    const wide = this.wide || comparing
    const drag = wide ? this.#wideDrag : this.#inspectorDrag
    return html`<div class="body">
      <div class="work">
        ${stage(
          this.#light(),
          !this.playerMode && !this.story.lanes.length,
          this.active?.command
        )}
        ${deck({
          playerMode: this.playerMode,
          story: this.story,
          pictureOf: this.pictureAt,
          active: this.active?.index,
          playing: this.player.playing,
          speed: this.player.speed,
          following: this.running ? this.following : undefined,
          onSeek: (index) => {
            this.player.stop()
            this.pick(index)
          },
          onDo: this.#do
        })}
      </div>
      ${
        this.panels && window.innerWidth >= NARROW_PX
          ? // A divider of its own for each size, or both would move with it.
            keyed(
              wide,
              drag.getSlider('inspector-grip z-10', 'Resize the panels')
            )
          : nothing
      }
      ${inspector(this, {
        open: this.panels,
        wide: this.wide,
        style: drag.getPosition(),
        onTab: (label) => (this.panel = label),
        onWide: comparing ? undefined : () => (this.wide = !this.wide)
      })}
    </div>`
  }

  /** The page on screen, small, for the light behind it. */
  #light(): string | undefined {
    const step = this.active
    return step && this.pictureAt(step)
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'wdio-devtools-studio': DevtoolsStudio
  }
}
