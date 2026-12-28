import { Element } from '@core/element'
import { html, nothing, type PropertyValues, type TemplateResult } from 'lit'
import { customElement, state, query } from 'lit/decorators.js'
import { guard } from 'lit/directives/guard.js'
import { consume } from '@lit/context'
import type {
  CommandLog,
  TraceActionChild,
  TraceActionGroupNode,
  TracePlayerFrame
} from '@wdio/devtools-shared'
import { failedCommands } from '@wdio/devtools-shared'

import {
  actionGroupsContext,
  commandContext,
  framesContext,
  playerArchiveContext,
  type PlayerArchive
} from '../../controller/context.js'
import { activeSpanAt } from '../workbench/active-entry.js'
import { actionText } from '../workbench/actionItems/target.js'
import { KBD } from '../../controller/keyboard.js'
import {
  PLAYER_RESTART_EVENT,
  PLAYER_SEEK_ACTION_EVENT,
  PLAYER_SPEED_EVENT,
  PLAYER_STATE_EVENT,
  SPEEDS,
  type PlayerState
} from './trace-timeline-constants.js'
import {
  formatTimecode,
  filmClips,
  frameAt,
  timeAxis,
  topGroups,
  type FilmClip,
  type TimeAxis
} from './trace-timeline-utils.js'
import { waitingLight } from '../placeholder-styles.js'
import { FILM_HEIGHT_PX, timelineStyles } from './trace-timeline-styles.js'
import { timelineSkin } from '../studio/skins/playback.js'
import {
  actionBar,
  failMarks,
  film,
  previewCaption,
  ruler,
  testMarks
} from './trace-timeline-marks.js'
import { FrameImages } from './frame-images.js'

/** Drawn before the strip has been measured. */
const UNMEASURED_THUMBS = 100
/** Share of the entry cache the strip's images may hold; the rest is for the selected frame and stored bodies. */
const STRIP_CACHE_SHARE = 0.75

/** Longest side of the frame shown over the strip while pointing at it. */
const PREVIEW_PX = 260

const COMPONENT = 'wdio-devtools-trace-timeline'

/** Player timeline strip: owns the playback clock, filmstrip, and playhead; wired to the controls bar and keyboard via window events, and drives the workbench via `show-command`. */
@customElement(COMPONENT)
export class TraceTimeline extends Element {
  @consume({ context: commandContext, subscribe: true })
  @state()
  commands: CommandLog[] = []

  @consume({ context: framesContext, subscribe: true })
  @state()
  frames: TracePlayerFrame[] = []

  @consume({ context: playerArchiveContext, subscribe: true })
  @state()
  archive?: PlayerArchive

  @consume({ context: actionGroupsContext, subscribe: true })
  @state()
  groups?: TraceActionChild[]

  @state() playing = false
  @state() speed = 1

  #rafId?: number
  #rafLast = 0
  #activeCommand?: CommandLog
  #started = false
  // Another action's span can cover the linked one's instant, so the link holds until the clock moves.
  #linkedAtMs?: number
  /** Set while this strip announces an action itself, so it does not answer its own event. */
  #announcing = false

  @query('[data-scrub]') scrubEl?: HTMLElement

  @query('.playhead') private playhead?: HTMLElement

  @query('.ahead') private ahead?: HTMLElement

  @query('.preview') private preview?: HTMLElement

  /** Where the pointer is over the strip, in ms from the start. */
  @state() private hoverMs?: number

  /** What the preview shows, kept while it fades out. */
  #previewedMs = 0
  #previewed?: string
  #dragging = false
  #images = new FrameImages(() => {
    this.#imagesRead++
    this.requestUpdate()
  })
  #imagesRead = 0
  #stripWidth = 0
  #clockMs = 0
  #resizeObserver?: ResizeObserver

  static styles = [
    ...Element.styles,
    waitingLight,
    timelineStyles,
    timelineSkin
  ]

  /** Playback position in ms relative to the recording start. */
  get currentMs(): number {
    return this.#clockMs
  }

  // Playback sets this for every frame, so it moves the playhead itself rather than rendering the strip again.
  set currentMs(ms: number) {
    this.#clockMs = ms
    this.#showClock()
  }

  #showClock(): void {
    const { currentMs, playing, speed } = this
    const duration = this.#duration
    const strip = this.scrubEl
    const played = Math.min(1, currentMs / duration)
    // On the two elements that move: a variable on the strip would restyle every bar for every frame.
    if (this.playhead && this.ahead) {
      this.playhead.style.transform = `translateX(${played * 100}%)`
      this.ahead.style.transform = `scaleX(${1 - played})`
    }
    if (!playing) {
      strip?.setAttribute('aria-valuenow', `${Math.round(currentMs)}`)
      strip?.setAttribute('aria-valuetext', this.#spokenPosition())
    }
    // Mirror playback state to the controls bar.
    window.dispatchEvent(
      new CustomEvent<PlayerState>(PLAYER_STATE_EVENT, {
        detail: { currentMs, duration, playing, speed }
      })
    )
  }

  #spokenPosition(): string {
    const action = this.#activeCommand && actionText(this.#activeCommand)
    return [formatTimecode(this.currentMs), action].filter(Boolean).join(', ')
  }

  connectedCallback(): void {
    super.connectedCallback()
    window.addEventListener(KBD.togglePlay, this.#onKbdTogglePlay)
    window.addEventListener(KBD.step, this.#onKbdStep)
    window.addEventListener(KBD.jump, this.#onKbdJump)
    window.addEventListener(KBD.speed, this.#onKbdSpeed)
    window.addEventListener(PLAYER_RESTART_EVENT, this.#onRestartEvent)
    window.addEventListener(PLAYER_SPEED_EVENT, this.#onSpeedEvent)
    window.addEventListener(PLAYER_SEEK_ACTION_EVENT, this.#onSeekAction)
    window.addEventListener('show-command', this.#onShowCommand)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    this.#resizeObserver?.disconnect()
    this.#resizeObserver = undefined
    this.#images.unpin(this.archive)
    this.#stopRaf()
    window.removeEventListener('pointermove', this.#onPointerMove)
    window.removeEventListener('pointerup', this.#onPointerUp)
    window.removeEventListener(KBD.togglePlay, this.#onKbdTogglePlay)
    window.removeEventListener(KBD.step, this.#onKbdStep)
    window.removeEventListener(KBD.jump, this.#onKbdJump)
    window.removeEventListener(KBD.speed, this.#onKbdSpeed)
    window.removeEventListener(PLAYER_RESTART_EVENT, this.#onRestartEvent)
    window.removeEventListener(PLAYER_SPEED_EVENT, this.#onSpeedEvent)
    window.removeEventListener(PLAYER_SEEK_ACTION_EVENT, this.#onSeekAction)
    window.removeEventListener('show-command', this.#onShowCommand)
  }

  #onSeekAction = (event: CustomEvent<string>): void => {
    const sorted = this.#sortedCommands
    const command = sorted.find(({ callId }) => callId === event.detail)
    if (command) {
      this.#jumpTo(command)
    }
  }

  // An action picked in the tree, the search or a panel: the clock goes there too.
  #onShowCommand = ({ detail }: CustomEvent<CommandEventProps>): void => {
    if (!this.#announcing && this.commands.includes(detail.command)) {
      this.#place(detail.command)
    }
  }

  #onRestartEvent = (): void => this.#restart()
  #onSpeedEvent = (event: Event): void => {
    this.speed = (event as CustomEvent<{ value: number }>).detail.value
  }

  #onKbdTogglePlay = (): void => this.#togglePlay()
  #onKbdStep = (event: Event): void =>
    this.#step((event as CustomEvent<{ dir: -1 | 1 }>).detail.dir)
  #onKbdJump = (event: Event): void =>
    this.#seekToMs(
      (event as CustomEvent<{ to: 'start' | 'end' }>).detail.to === 'end'
        ? this.#duration
        : 0
    )
  #onKbdSpeed = (event: Event): void => {
    const delta = (event as CustomEvent<{ delta: -1 | 1 }>).detail.delta
    const i = SPEEDS.indexOf(this.speed)
    const next = Math.min(
      SPEEDS.length - 1,
      Math.max(0, (i < 0 ? 1 : i) + delta)
    )
    this.speed = SPEEDS[next]
  }

  // ─── window / geometry ────────────────────────────────────────────────────

  // Read for every mark of every playback frame, so kept until the actions or frames change.
  #axisCache?: TimeAxis

  get #axis(): TimeAxis {
    if (
      this.#axisCache?.commands !== this.commands ||
      this.#axisCache.frames !== this.frames
    ) {
      this.#axisCache = timeAxis(this.commands, this.frames)
    }
    return this.#axisCache
  }

  get #start(): number {
    return this.#axis.start
  }

  get #duration(): number {
    return this.#axis.duration
  }

  get #sortedCommands(): CommandLog[] {
    return this.#axis.sorted
  }

  #fraction(timestamp: number): number {
    return Math.min(1, Math.max(0, (timestamp - this.#start) / this.#duration))
  }

  // ─── playback ─────────────────────────────────────────────────────────────

  protected firstUpdated(): void {
    this.#resizeObserver = new ResizeObserver(([entry]) => {
      this.#stripWidth = entry.contentRect.width
      this.requestUpdate()
    })
    if (this.scrubEl) {
      this.#resizeObserver.observe(this.scrubEl)
    }
    // Defer one frame so the browser pane (which attaches its `show-command`
    // listener after `await updateComplete`) is ready to receive the first frame.
    requestAnimationFrame(() => this.#syncActiveCommand())
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    // Another trace of the run: it opens as the first one did, not at the last one's clock.
    if (changed.has('archive') && changed.get('archive')) {
      this.playing = false
      this.#stopRaf()
      this.currentMs = 0
      this.#started = false
      this.#activeCommand = undefined
      this.#linkedAtMs = undefined
    }
  }

  protected updated(): void {
    // Commands may arrive after mount; emit the first frame once they do. Marking its bar is a render of its own.
    if (!this.#started && this.commands.length) {
      void this.updateComplete.then(() => this.#syncActiveCommand())
    }
    this.#showClock()
  }

  #stopRaf(): void {
    if (this.#rafId !== undefined) {
      cancelAnimationFrame(this.#rafId)
      this.#rafId = undefined
    }
  }

  #togglePlay(): void {
    if (this.playing) {
      this.playing = false
      this.#stopRaf()
      return
    }
    if (this.currentMs >= this.#duration) {
      this.currentMs = 0
    }
    this.#linkedAtMs = undefined
    this.playing = true
    this.#rafLast = performance.now()
    this.#rafId = requestAnimationFrame(this.#tick)
  }

  #tick = (now: number): void => {
    const delta = (now - this.#rafLast) * this.speed
    this.#rafLast = now
    const next = this.currentMs + delta
    if (next >= this.#duration) {
      this.currentMs = this.#duration
      this.playing = false
      this.#stopRaf()
      this.#syncActiveCommand()
      return
    }
    this.currentMs = next
    this.#syncActiveCommand()
    this.#rafId = requestAnimationFrame(this.#tick)
  }

  #seekToMs(ms: number): void {
    this.#linkedAtMs = undefined
    this.currentMs = Math.min(this.#duration, Math.max(0, ms))
    this.#syncActiveCommand()
  }

  #seekToTimestamp(timestamp: number): void {
    this.#seekToMs(timestamp - this.#start)
  }

  #step(direction: -1 | 1): void {
    const timestamps = this.#sortedCommands.map((c) => c.timestamp ?? 0)
    const clock = this.#start + this.currentMs
    if (direction === 1) {
      const next = timestamps.find((ts) => ts > clock + 1)
      if (next !== undefined) {
        this.#seekToTimestamp(next)
      }
      return
    }
    const prev = [...timestamps].reverse().find((ts) => ts < clock - 1)
    this.#seekToTimestamp(prev ?? this.#start)
  }

  #restart(): void {
    this.playing = false
    this.#stopRaf()
    this.#seekToMs(0)
  }

  // Dispatch `show-command` for the action active at the current clock so the
  // (reused) browser pane updates its screenshot.
  #syncActiveCommand(): void {
    const sorted = this.#sortedCommands
    if (!sorted.length) {
      return
    }
    if (this.#linkedAtMs === this.currentMs) {
      return
    }
    // A failed trace opens on what failed; a link in the address still wins, since it seeks after this.
    const [failed] = this.#started ? [] : failedCommands(this.commands)
    if (failed) {
      this.#jumpTo(failed)
      return
    }
    const clock = this.#start + this.currentMs
    const command = activeSpanAt(sorted, clock) ?? sorted[0]
    if (this.#started && command === this.#activeCommand) {
      return
    }
    this.#announce(command)
  }

  /** Puts the clock on `command` and says so, as a link asks. */
  #jumpTo(command: CommandLog): void {
    this.#place(command)
    this.#announce(command)
  }

  #place(command: CommandLog): void {
    this.playing = false
    this.#stopRaf()
    this.currentMs = Math.min(
      this.#duration,
      Math.max(0, command.timestamp - this.#start)
    )
    this.#linkedAtMs = this.currentMs
    this.#select(command)
  }

  #select(command: CommandLog): void {
    this.#started = true
    this.#activeCommand = command
    this.requestUpdate()
  }

  #announce(command: CommandLog): void {
    this.#select(command)
    this.#announcing = true
    window.dispatchEvent(
      new CustomEvent<CommandEventProps>('show-command', {
        detail: { command }
      })
    )
    this.#announcing = false
  }

  // ─── scrubbing (drag anywhere on the strip) ───────────────────────────────

  #fractionFromClientX(clientX: number): number {
    const rect = this.scrubEl?.getBoundingClientRect()
    if (!rect || rect.width <= 0) {
      return 0
    }
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
  }

  #onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) {
      return
    }
    this.playing = false
    this.#stopRaf()
    this.#dragging = true
    this.requestUpdate()
    window.addEventListener('pointermove', this.#onPointerMove)
    window.addEventListener('pointerup', this.#onPointerUp)
    this.#seekToMs(this.#fractionFromClientX(event.clientX) * this.#duration)
  }

  #onPointerMove = (event: PointerEvent): void => {
    if (!this.#dragging) {
      return
    }
    this.#seekToMs(this.#fractionFromClientX(event.clientX) * this.#duration)
  }

  #onPointerUp = (): void => {
    this.#dragging = false
    this.requestUpdate()
    window.removeEventListener('pointermove', this.#onPointerMove)
    window.removeEventListener('pointerup', this.#onPointerUp)
  }

  #onHover = (event: PointerEvent): void => {
    this.hoverMs = this.#fractionFromClientX(event.clientX) * this.#duration
    this.preview?.togglePopover(true)
  }

  #onLeave = (): void => {
    this.hoverMs = undefined
    this.preview?.togglePopover(false)
  }

  // ─── render ───────────────────────────────────────────────────────────────

  /** Width over height of a captured frame, from the first capture's own pixels: the metadata viewport disagrees with the screenshot on both mobile platforms. */
  get #frameAspect(): number {
    const size = this.archive?.frameSize
    return size ? size.width / size.height : 16 / 9
  }

  /** As many pictures as fit the strip's width, so a long trace reads a few images rather than every one. */
  get #clips(): FilmClip[] {
    const fit = this.#stripWidth
      ? this.#stripWidth / (FILM_HEIGHT_PX * this.#frameAspect)
      : UNMEASURED_THUMBS
    return filmClips(this.#axis, Math.min(fit, this.#thumbsCached))
  }

  /** As many frames as the cache can hold at once, so the strip never evicts its own thumbnails. */
  get #thumbsCached(): number {
    const archive = this.archive
    if (!archive?.frameBytes) {
      return Infinity
    }
    return Math.floor(
      (archive.entries.maxBytes * STRIP_CACHE_SHARE) / archive.frameBytes
    )
  }

  #renderFilm(): TemplateResult {
    if (!this.frames.length) {
      return html`<div class="film empty">No frames captured</div>`
    }
    const clips = this.#clips
    // None past what the cache holds, so a frame larger than the budget stays a placeholder.
    const imaged = new Set(
      clips
        .flatMap(({ frame }) => (frame ? [frame.entry] : []))
        .slice(0, this.#thumbsCached)
    )
    const hovered = this.#hoveredFrame?.entry
    this.#images.pin(this.archive, hovered ? [...imaged, hovered] : imaged)
    return film(clips, (entry) =>
      imaged.has(entry) ? this.#images.src(this.archive, entry) : undefined
    )
  }

  get #tests(): TraceActionGroupNode[] {
    return topGroups(this.groups)
  }

  /** The test running `at`, in a trace that holds several. */
  #testAt(at: number): string | undefined {
    const running = this.#tests.filter(({ startTime }) => startTime <= at)
    return running[running.length - 1]?.title
  }

  #renderActionTrack(): TemplateResult {
    return html`<div class="actions">
      ${guard([this.#axis, this.#activeCommand], () =>
        this.#axis.outermost.map((command) =>
          actionBar(
            command,
            this.#fraction(command.startTime ?? command.timestamp),
            this.#fraction(command.timestamp),
            command === this.#activeCommand
          )
        )
      )}
    </div>`
  }

  get #hoveredFrame(): TracePlayerFrame | undefined {
    return this.hoverMs === undefined
      ? undefined
      : frameAt(this.frames, this.#start + this.hoverMs)
  }

  /** The page under the pointer, larger than the strip can show it, and what ran then. */
  #renderPreview(): TemplateResult {
    const at = this.hoverMs ?? this.#previewedMs
    this.#previewedMs = at
    const frame = frameAt(this.frames, this.#start + at)
    const strip = this.scrubEl?.getBoundingClientRect() ?? new DOMRect()
    const src =
      this.hoverMs === undefined
        ? this.#previewed
        : frame && this.#images.src(this.archive, frame.entry)
    this.#previewed = src
    const action = activeSpanAt(this.#sortedCommands, this.#start + at)
    const width = Math.min(PREVIEW_PX, PREVIEW_PX * this.#frameAspect)
    const middle = strip.left + (at / this.#duration) * strip.width
    const left = Math.max(
      8,
      Math.min(window.innerWidth - width - 20, middle - width / 2)
    )
    return html`<div
      class="preview"
      popover="manual"
      style="left:${left}px;bottom:${
        window.innerHeight - strip.top + 10
      }px;width:${width}px"
    >
      ${
        src
          ? html`<img
              src="${src}"
              alt=""
              style="aspect-ratio:${this.#frameAspect}"
            />`
          : nothing
      }
      ${previewCaption(at, action, this.#testAt(this.#start + at))}
    </div>`
  }

  render() {
    return html`
      <div
        data-scrub
        class="strip ${this.playing || this.#dragging ? 'moving' : ''}"
        role="slider"
        tabindex="0"
        aria-label="Position in the trace"
        aria-valuemin="0"
        aria-valuemax="${Math.round(this.#duration)}"
        @pointerdown="${this.#onPointerDown}"
        @pointermove="${this.#onHover}"
        @pointerleave="${this.#onLeave}"
      >
        ${guard(
          [
            this.#axis,
            this.archive,
            this.#stripWidth,
            this.#imagesRead,
            this.#hoveredFrame
          ],
          () => this.#renderFilm()
        )}
        ${testMarks(this.#tests, (time) => this.#fraction(time))}
        ${failMarks(this.commands, (time) => this.#fraction(time))}
        ${this.#renderActionTrack()}
        <div class="ahead"></div>
        ${ruler(this.#duration)}
        ${
          this.hoverMs === undefined
            ? nothing
            : html`<div
                class="aim"
                style="left:${(this.hoverMs / this.#duration) * 100}%"
              ></div>`
        }
        <div class="playhead"></div>
      </div>
      ${this.#renderPreview()}
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: TraceTimeline
  }
}
