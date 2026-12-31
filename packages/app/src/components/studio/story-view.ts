import { property, state } from 'lit/decorators.js'
import type { PropertyValues } from 'lit'

import type { CommandLog } from '@wdio/devtools-shared'
import { PLAYER_SEEK_ACTION_EVENT } from '../browser/trace-timeline-constants.js'
import { showCommand } from '../search/open-target.js'
import {
  REVEAL_TEST_EVENT,
  SEVERAL_STARTED_EVENT
} from '../../controller/constants.js'
import { emit } from '../../controller/keyboard.js'
import {
  canLaunch,
  firstStepOf,
  launchTest,
  stepsOf,
  stopRun,
  type LaunchEvent
} from './launch.js'
import { windowsOf, WindowStack } from './browser-windows.js'
import { pictureOf, Pictures } from './pictures.js'
import { SPEEDS, StoryPlayer } from './player.js'
import { stepText } from './step-label.js'
import { RunInputs } from './run-inputs.js'
import { liveSources, rootEntries, traceSources } from './story-source.js'
import {
  buildStory,
  firstFailure,
  lastStepOfTest,
  latestStep,
  newestOf,
  stepKey,
  type Lane,
  type Story,
  type StoryStep
} from './story.js'

/** A run told step by step: which step is on screen, how it follows a live run and how it plays. */
export abstract class StoryView extends RunInputs {
  @property({ type: Boolean }) playerMode = false
  /** The run has tests to list and launch: a live test runner's. */
  @property({ type: Boolean }) hasTests = false

  @state() protected activeKey?: string
  /** The view keeps up with the running test. */
  @state() protected following = true

  protected story: Story = { lanes: [], steps: [] }
  protected readonly pictures = new Pictures(() => this.requestUpdate())
  protected readonly player = new StoryPlayer(this, () => this.#stepOn())
  /** The browsers of a run that has several at once. */
  protected readonly stack = new WindowStack()
  #restack?: ReturnType<typeof setTimeout>
  /** The step in front that the list and the source show. */
  #shown?: StoryStep
  #byKey = new Map<string, StoryStep>()
  /** Goes on between two tests, when none of them runs: a planned run has some to come. */
  #suiteRuns = false
  #opened = false
  #wasRunning = false
  /** The run ended while it was watched. */
  #ended = false
  /** This element sent the `show-command` being handled. */
  #announcing = false
  /** A step was picked in this run, so the page shows steps and no longer follows by itself. */
  #picked = false

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener('show-command', this.#onShowCommand)
    window.addEventListener(PLAYER_SEEK_ACTION_EVENT, this.#onSeekAction)
    window.addEventListener('app-test-select', this.#onTestSelect)
    window.addEventListener(SEVERAL_STARTED_EVENT, this.#onSeveral)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    window.removeEventListener('show-command', this.#onShowCommand)
    window.removeEventListener(PLAYER_SEEK_ACTION_EVENT, this.#onSeekAction)
    window.removeEventListener('app-test-select', this.#onTestSelect)
    window.removeEventListener(SEVERAL_STARTED_EVENT, this.#onSeveral)
    this.pictures.clear()
    clearTimeout(this.#restack)
  }

  // ---- The story

  protected get active(): StoryStep | undefined {
    return this.activeKey === undefined
      ? undefined
      : this.#byKey.get(this.activeKey)
  }

  protected get lane(): Lane | undefined {
    const step = this.active
    return step && this.story.lanes[step.lane]
  }

  /** A test runs, or waits for its turn. */
  protected get running(): boolean {
    return this.#suiteRuns
  }

  /** The page goes along with the run, rather than showing one step after the other. */
  protected get pageFollows(): boolean {
    return this.running && this.following && !this.#picked && !this.#isOver()
  }

  /** A small copy of the page at `step`, once it is made. */
  protected readonly pictureAt = (step: StoryStep): string | undefined =>
    this.pictures.get(
      pictureOf(step.command, this.frames, this.archive?.snapshotSources)
    )

  willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('archive')) {
      // Another trace is on screen.
      this.pictures.use(this.archive)
      this.#opened = false
      this.activeKey = undefined
      this.player.stop()
    }
    if (changed.get('commands')?.length && !this.commands?.length) {
      this.runStarts()
    }
    if (
      ['commands', 'suites', 'groups', 'plan'].some((name) =>
        changed.has(name as never)
      )
    ) {
      this.#tell()
    }
    this.#arrange()
    if (!this.story.lanes.length) {
      this.#opened = false
      this.pictures.clear()
    }
  }

  #tell(): void {
    const commands = this.commands ?? []
    this.#suiteRuns =
      !this.playerMode &&
      (Boolean(this.plan?.files) ||
        rootEntries(this.suites).some(({ state }) => state === 'running'))
    this.story = this.playerMode
      ? buildStory(traceSources(this.groups, commands), commands)
      : buildStory(
          liveSources(this.suites, commands),
          commands,
          this.story.lanes
        )
    this.#byKey = new Map(this.story.steps.map((step) => [step.key, step]))
    const { front } = this.stack
    if (this.#suiteRuns || front) {
      this.stack.update(
        windowsOf(this.story.lanes, rootEntries(this.suites)),
        this.#suiteRuns
      )
    }
    const step = this.active
    if (!front && step) {
      // The browser on screen is the one in front once others run beside it.
      this.stack.show(this.story.lanes[step.lane].uid, !this.following)
    }
  }

  #arrange(): void {
    clearTimeout(this.#restack)
    const due = this.stack.arrange()
    if (due !== undefined) {
      this.#restack = setTimeout(() => this.requestUpdate(), due)
    }
  }

  /** Whoever started it, a run is followed from its start. */
  protected runStarts(): void {
    this.#picked = false
    this.stack.reset()
    if (!this.playerMode) {
      this.following = true
      this.#ended = false
      this.player.stop()
    }
  }

  protected updated(_changed: PropertyValues<this>): void {
    if (this.#opened) {
      this.#keepUp()
    } else if (this.story.steps.length) {
      this.#opened = true
      // Once the panels are there to be told.
      void this.updateComplete.then(() => this.#enter())
    }
  }

  /** The first look at a run: its failure, but for one selected by the link that was opened. */
  #enter(): void {
    this.#wasRunning = this.running
    if (this.active) {
      return
    }
    if (this.#wasRunning) {
      this.#keepUp()
      return
    }
    const failure = firstFailure(this.story)
    const first = failure ?? this.story.steps[0]
    // A trace always has a selected action: its link and its panels are told by it.
    if (failure || this.playerMode) {
      this.select(first)
    }
  }

  /** Follows a live run: its newest step while it runs, its failure once it ends. */
  #keepUp(): void {
    const running = this.running
    const ends = !running && this.#wasRunning
    this.#ended = !running && (this.#ended || this.#wasRunning)
    this.#wasRunning = running
    if (!this.following || this.player.playing) {
      return
    }
    const story = this.story
    const at = this.active?.index
    // An assertion, failed or not, can be told after its test has ended.
    const next = running
      ? this.#inFront(at)
      : this.#ended
        ? (this.#comparedEnd() ??
          (this.stack.pinned ? this.#inFront(at) : undefined) ??
          firstFailure(story, true) ??
          lastStepOfTest(story, at))
        : undefined
    if (!next || next.key === this.activeKey) {
      // Only the view followed the run; the panels are told where it ended.
      if (ends && this.active) {
        this.select(this.active)
      }
    } else if (running && !this.#picked && !this.#isOver()) {
      // A followed run's page follows it by itself, until a step is picked.
      this.activeKey = next.key
    } else {
      this.select(next)
    }
    this.#followFront()
  }

  /** The list and the source have a running test for each browser: they go along with the one in front. */
  #followFront(): void {
    const step = this.active
    if (!step || !this.running || !this.stack.front) {
      return
    }
    this.#announce(() => this.#selectTestOf(step))
    const before = this.#shown
    if (step.key === before?.key) {
      return
    }
    this.#shown = step
    const { callSource } = step.command
    if (callSource) {
      emit('app-source-track', { callSource })
    }
    // A picked step has its own row brought into view.
    if (!this.#picked && step.command.testUid !== before?.command.testUid) {
      emit(REVEAL_TEST_EVENT, { uid: this.story.lanes[step.lane].uid })
    }
  }

  /** The browser in front was brought there after it was done, and its worker may be on with another suite. */
  #isOver(): boolean {
    const { front, pinned } = this.stack
    return pinned && front?.state !== 'running'
  }

  /** What the browser in front is at, or what failed in it; without several, the newest step. */
  #inFront(at: number | undefined): StoryStep | undefined {
    const { front } = this.stack
    if (!front) {
      return latestStep(this.story, at)
    }
    const { lane, lanes, state } = front
    const failed =
      state === 'failed' ? lane.steps.find((step) => step.failed) : undefined
    // A test that has just started has done nothing yet.
    return failed ?? newestOf(lane) ?? newestOf(lanes[lanes.length - 1])
  }

  /** The steps of the selected test or suite when a run of it is preserved: Compare goes away with that selection. */
  #comparedSteps(): StoryStep[] {
    const uid = this.selectedTestUid
    return uid && this.baselines?.has(uid)
      ? stepsOf(this.story, this.suites, uid)
      : []
  }

  #comparedEnd(): StoryStep | undefined {
    const steps = this.#comparedSteps()
    return steps.find(({ failed }) => failed) ?? steps[steps.length - 1]
  }

  // ---- Selecting

  /** Makes `step` the selected one everywhere: the panels and the replayed page show it too. `announced` when what it is in was just selected. */
  protected select(step: StoryStep, announced = false): void {
    this.activeKey = step.key
    this.stack.show(this.story.lanes[step.lane].uid, false)
    this.#announce(() => {
      showCommand(step.command)
      if (!announced) {
        this.#selectTestOf(step)
      }
    })
  }

  #announce(tell: () => void): void {
    this.#announcing = true
    tell()
    this.#announcing = false
  }

  #selectTestOf(step: StoryStep): void {
    const { uid, listed } = this.story.lanes[step.lane]
    if (
      listed &&
      uid !== this.selectedTestUid &&
      !this.#comparedSteps().includes(step)
    ) {
      this.dispatchEvent(
        new CustomEvent('app-test-select', {
          detail: uid,
          bubbles: true,
          composed: true
        })
      )
    }
  }

  /** The browser of a test comes to the front and is followed there. */
  protected bringForward(laneUid: string): void {
    this.player.stop()
    this.following = true
    this.#picked = false
    this.stack.show(laneUid, true)
    emit(REVEAL_TEST_EVENT, { uid: laneUid, open: true })
    this.requestUpdate()
  }

  /** Selects a step by hand, which the view then goes to. */
  protected pick(index: number, announced = false): StoryStep | undefined {
    const step = this.story.steps[index]
    if (!step) {
      return undefined
    }
    this.following = false
    this.select(step, announced)
    this.stack.show(this.story.lanes[step.lane].uid, true)
    return step
  }

  protected pickNext(dir: -1 | 1): StoryStep | undefined {
    this.player.stop()
    const at = this.active?.index ?? (dir > 0 ? -1 : 0)
    return this.pick(at + dir)
  }

  /** The player's own step: the view goes along unless it was taken. */
  #stepOn(): StoryStep | undefined {
    const step = this.story.steps[(this.active?.index ?? -1) + 1]
    if (step) {
      this.select(step)
    }
    return step
  }

  protected pickTest(dir: -1 | 1): void {
    const { lanes } = this.story
    const from = this.lane ? lanes.indexOf(this.lane) : dir > 0 ? -1 : 0
    for (let lane = from + dir; lanes[lane]; lane += dir) {
      if (this.pickLane(lanes[lane])) {
        return
      }
    }
  }

  /** Goes to what failed in a test, or to its start; false for one with no steps. */
  protected pickLane(lane: Lane): boolean {
    const { steps } = lane
    if (steps.length) {
      this.player.stop()
      this.pick((steps.find(({ failed }) => failed) ?? steps[0]).index)
    }
    return steps.length > 0
  }

  protected showFailure(): void {
    const failure = firstFailure(this.story)
    if (failure) {
      this.player.stop()
      this.pick(failure.index)
    }
  }

  #onShowCommand = (event: CustomEvent<CommandEventProps>): void => {
    this.#picked = true
    const command = event.detail?.command
    if (this.#announcing || !command) {
      return
    }
    const step = this.#stepOf(command)
    if (step) {
      this.player.stop()
      this.following = false
      this.activeKey = step.key
      this.stack.show(this.story.lanes[step.lane].uid, true)
    }
  }

  /** A test, suite or Cucumber step picked in a list: the view goes to what failed in it, or to its start. */
  #onTestSelect = ({ detail: uid }: CustomEvent<string>): void => {
    if (this.#announcing) {
      return
    }
    const step = firstStepOf(this.story, this.suites, uid)
    const { windows } = this.stack
    if (
      windows.some(({ state, lane }) => state === 'running' && lane.uid === uid)
    ) {
      this.bringForward(uid)
    } else if (step) {
      this.player.stop()
      this.pick(step.index, true)
    } else if (this.story.lanes.some((lane) => lane.uid === uid)) {
      // A test that did nothing, a skipped one say: no other test's step stays on for it.
      this.player.stop()
      this.following = false
      this.activeKey = undefined
    }
  }

  /** The step a command is, or the one that issued it. */
  #stepOf(command: CommandLog): StoryStep | undefined {
    const own = this.#byKey.get(stepKey(command))
    if (own || command.parentId === undefined) {
      return own
    }
    const parent = this.commands?.find(({ id }) => id === command.parentId)
    return parent && this.#stepOf(parent)
  }

  #onSeekAction = (event: Event): void => {
    const callId = (event as CustomEvent<string>).detail
    const step = this.story.steps.find(
      ({ command }) => command.callId === callId
    )
    if (step) {
      this.pick(step.index)
    }
  }

  // ---- Playing

  protected togglePlay(): void {
    if (this.player.playing) {
      this.player.stop()
      return
    }
    const { steps } = this.story
    const at = this.active?.index
    const start = at === undefined || at === steps.length - 1 ? 0 : at
    const step = this.pick(start)
    if (step) {
      this.player.play(step)
    }
  }

  protected cycleSpeed(): void {
    const last = this.player.speed === SPEEDS[SPEEDS.length - 1]
    this.player.changeSpeed(last ? -SPEEDS.length : 1)
  }

  protected toggleFollow(): void {
    this.following = !this.following
    this.#picked = !this.following
    this.activeKey = this.following ? undefined : this.activeKey
  }

  // ---- Running tests again

  #onSeveral = (): void => this.runStarts()

  // One function for good, so that what is handed it is not drawn again for a new one.
  protected readonly canRun = (uid: string): boolean =>
    canLaunch(this.metadata, this.suites, uid)

  protected launch(uid: string, type: LaunchEvent): void {
    if (launchTest(this.renderRoot, this.suites, uid, type)) {
      this.runStarts()
    }
  }

  protected stopRun(): void {
    stopRun(this.renderRoot)
  }

  protected spoken(): string {
    const step = this.active
    // A run that is followed would be read out without end.
    const followed = this.running && this.following
    const of = this.running ? '' : ` of ${this.story.steps.length}`
    return step && !this.player.playing && !followed
      ? `Step ${step.index + 1}${of}: ${stepText(step.command)}${step.failed ? ', failed' : ''}`
      : ''
  }
}
