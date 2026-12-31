import { Element } from '@core/element'
import { html, nothing, type PropertyValues } from 'lit'
import { consume } from '@lit/context'
import { snapshotStyles } from './snapshot-styles.js'
import { pageSkin } from '../studio/skins/page.js'
import { compactSelectStyles } from '../shared-styles.js'
import { renderBrowserChrome } from './browser-chrome.js'
import {
  deviceFrameSize,
  edgeInset,
  renderDeviceChrome
} from './device-frame.js'
import { phoneStyles, renderScreen, type Phone } from './phone.js'
import {
  phoneBars,
  isSideways,
  picturesPageOnly,
  screenOf,
  unmeasuredPhone
} from './phone-screen.js'
import {
  drawElementOverlay,
  clearElementOverlay,
  MUTATION_SELECTOR,
  resolveTestSelector
} from './element-overlay.js'
import { commandPageUrl } from './url-at-timestamp.js'
import { LiveFollow, QUIET_MS, type FollowStep } from './live-follow.js'
import { mutationForCommand } from './mutation-at-command.js'
import { centreInPage } from './scroll-in-page.js'
import {
  documentRootIndex,
  isDocumentRoot,
  MutationReplay,
  replayMutations
} from './mutation-replay.js'

import { customElement, property, query, state } from 'lit/decorators.js'
import { PageHandoff } from './page-handoff.js'
import { PageTurns } from './page-turns.js'
import { glide } from '../../utils/motion.js'
import { PlayerFrames } from './player-frame.js'
import {
  besideWorkersOf,
  workerOf,
  imageDimensions,
  imageMime,
  type CommandLog,
  type ImageSize,
  type TracePlayerFrame
} from '@wdio/devtools-shared'

import {
  mutationContext,
  metadataContext,
  metadataBySessionContext,
  commandContext,
  framesContext,
  playerArchiveContext,
  recordingsContext,
  type PlayerArchive,
  type Recording
} from '../../controller/context.js'
import {
  OPEN_DOCK_TAB_EVENT,
  TRY_SELECTOR_EVENT
} from '../../controller/constants.js'
import type { Metadata, MetadataBySession } from '@wdio/devtools-shared'

import '../placeholder.js'
import './screencast-player.js'
import './selector-tester.js'
import type { DevtoolsSelectorTester } from './selector-tester.js'
import '~icons/mdi/eyedropper.js'
import '~icons/mdi/select-multiple.js'

/** Narrowest browser frame: its address bar, page tools and view switch side by side. */
const MIN_BROWSER_FRAME_WIDTH = 480

/** Narrowest header over a phone: its name, the page tools and the view switch. */
const MIN_PHONE_HEADER_WIDTH = 340

const COMPONENT = 'wdio-devtools-browser'
@customElement(COMPONENT)
export class DevtoolsBrowser extends Element {
  #replay = new MutationReplay({
    document: () => this.iframe?.contentDocument ?? undefined,
    pageUrl: () => this.#activeUrl || this.metadata?.url || 'unknown',
    rendered: () => this.#setIframeSize()
  })
  #activeUrl?: string
  #liveFollow = new LiveFollow()
  /** Follow steps and selections run one at a time: each rebuilds the replay's shared fragment. */
  #following: Promise<void> = Promise.resolve()
  /** The step the replay shows, and the document it was drawn in. */
  #replayed?: { at: TraceMutation; in?: Document | null }
  /** Base64 PNG of the screenshot for the currently selected command, or null. */
  #screenshotData: string | null = null
  /** The selected command is of the run before this one: what this run's page looked like says nothing about it. */
  #fromEarlierRun = false
  /** A player trace's frame for the selected command, read from its zip. */
  #playerFrames = new PlayerFrames(() => this.requestUpdate())
  /** The skeleton over the page, until there is one to see. */
  #handoff = new PageHandoff(this)
  /** One page over to the next, while a run is followed or another browser comes to the front. */
  #turns = new PageTurns(this)
  /** Where the page lies, under the room for the bars of other browsers. */
  #place?: { top: number; width: number; room: string }
  /** Index into `recordings` of the one shown. */
  #activeVideoIdx = 0
  /**
   * Which view is active in the browser panel.
   * 'video'    — always show the screencast player (default when a recording exists)
   * 'snapshot' — show DOM mutations replay and per-command screenshots
   */
  #viewMode: 'snapshot' | 'video' = 'snapshot'
  /** The actions captured when a recording took the view by itself; one more means the run went on, in another test. */
  #actionsAtRecording?: number
  /** When on, outline the elements the test interacted with (their command
   *  target selectors) on the replayed page; click a box to copy its locator. */
  #overlayOn = false
  /** How many elements the overlay outlined; it says so when there are none. */
  #outlined = 0
  /** The selector being tried on the page; undefined while its bar is closed. */
  #triedSelector?: string

  /** Whoever holds this browser keeps a picture over it until the page is there, so it draws no skeleton. */
  @property({ type: Boolean, reflect: true })
  covered = false

  /** The step a followed run is at: parallel workers each have a page, and its own is the one to show. */
  @property({ attribute: false })
  watched?: CommandLog

  /** The run is followed by itself, and no step of it was selected. */
  @property({ type: Boolean }) follows = false
  /** It was just told to follow, and waits for the first step of the run. */
  #toFollow = false

  /** This run had several browsers at once: the recording of another one does not take the view. */
  @property({ type: Boolean }) several = false

  @consume({ context: metadataContext, subscribe: true })
  metadata: Metadata | undefined = undefined

  @consume({ context: metadataBySessionContext, subscribe: true })
  metadataBySession: MetadataBySession | undefined = undefined

  @consume({ context: mutationContext, subscribe: true })
  mutations: TraceMutation[] = []

  @consume({ context: commandContext, subscribe: true })
  commands: CommandLog[] = []

  @consume({ context: framesContext, subscribe: true })
  frames: TracePlayerFrame[] = []

  @consume({ context: playerArchiveContext, subscribe: true })
  archive: PlayerArchive | undefined = undefined

  @consume({ context: recordingsContext, subscribe: true })
  @state()
  recordings: Recording[] = []

  static styles = [
    ...Element.styles,
    compactSelectStyles,
    snapshotStyles,
    pageSkin,
    phoneStyles
  ]

  @query('iframe:not(.before)')
  iframe?: HTMLIFrameElement

  @query('.page-tool.pick')
  private selectorTool?: HTMLButtonElement

  @query('wdio-devtools-selector-tester')
  selectorTester?: DevtoolsSelectorTester

  @query('header')
  header?: HTMLIFrameElement

  @query('section')
  section?: HTMLElement

  @query('.screen')
  screen?: HTMLElement

  /**
   * Watches the player's OWN box rather than the window. Re-fitting used to
   * hang off `resize` and `window-drag`, so it depended on whoever changed the
   * layout announcing it — and the dock divider, the sidebar collapsing and
   * browser zoom announce nothing. Every one of those moves this box.
   */
  #boxObserver?: ResizeObserver

  /** The window events the player handles while connected, as one table so its
   *  registration and its teardown cannot drift. Every handler is a per-instance
   *  arrow field, so the reference removeEventListener gets is the one that was
   *  added — a bound method would produce a new function per call and never
   *  detach. Sizing is not among them: that is the ResizeObserver's job. */
  #windowListeners(): ReadonlyArray<readonly [string, EventListener]> {
    return [
      ['app-mutation-highlight', this.#highlightMutation],
      ['app-mutation-select', this.#handleMutationSelect],
      ['a11y-highlight', this.#highlightBySelector],
      ['show-command', this.#handleShowCommand],
      [TRY_SELECTOR_EVENT, this.#handleTrySelector]
    ]
  }

  async connectedCallback() {
    super.connectedCallback()
    for (const [type, handler] of this.#windowListeners()) {
      window.addEventListener(type, handler)
    }
    // Safe against the observer loop: this watches the host, and the sizing it
    // triggers writes to a descendant. The host is laid out by its parent
    // (width/height 100%), so nothing it writes can feed back into this box.
    this.#boxObserver = new ResizeObserver(() => this.#handleResize())
    this.#boxObserver.observe(this)
    await this.updateComplete
  }

  // Lit calls connectedCallback again on every re-connect, so a listener left
  // behind keeps a discarded player working — it still replays into its detached
  // iframe and collects arriving recordings — and makes the re-connected one
  // handle every event twice.
  disconnectedCallback() {
    super.disconnectedCallback()
    clearTimeout(this.#quietCheck)
    for (const [type, handler] of this.#windowListeners()) {
      window.removeEventListener(type, handler)
    }
    this.#boxObserver?.disconnect()
    this.#boxObserver = undefined
    this.#playerFrames.release(this.archive)
  }

  #captureShape?: { screenshot: string; size: ImageSize | null }

  /** Shape of the capture on screen, from its own decoded pixels. Memoized on
   *  the frame it was read from, because this is read per render and per rAF. */
  get #captureSize(): ImageSize | null {
    const screenshot = this.#screenshotData ?? this.#latestAutoScreenshot
    if (!screenshot) {
      // A REPLAYED capture keeps its images in its zip: the shown frame's size
      // once read, the first frame's (which the reader measured) until then.
      const frameSize = this.#playerFrames.size ?? this.archive?.frameSize
      if (frameSize) {
        return frameSize
      }
      // A trace with no frame has no screenshot to measure at all. Without a
      // fallback no native trace could ever draw device chrome, because the
      // shape was undecidable, and the player framed a phone as a desktop
      // browser.
      //
      // Only a PORTRAIT viewport is trusted for it. The reader substitutes a
      // synthetic 1280x720 for a trace that recorded no viewport, and that
      // shape is indistinguishable from a real one here — so a capture whose
      // geometry was never measured would be drawn as a landscape,
      // desktop-proportioned "device". Landscape costs nothing to refuse:
      // `#deviceLayout` already sends that shape to the stacked layout, so a
      // frame is not wanted there either.
      //
      // Still a fallback, not the primary: a native screenshot's pixels and
      // its window size genuinely differ (a Pixel reports 1080x2219 for a
      // 1080x2400 shot), so the image is the truer answer when there is one.
      const viewport = this.metadata?.viewport
      const portrait = Boolean(
        viewport?.width && viewport?.height && viewport.height > viewport.width
      )
      return portrait
        ? { width: viewport!.width, height: viewport!.height }
        : null
    }
    if (this.#captureShape?.screenshot !== screenshot) {
      this.#captureShape = { screenshot, size: imageDimensions(screenshot) }
    }
    return this.#captureShape.size
  }

  /** The page replayed; none for a step of the run before this one. */
  get #replays(): boolean {
    if (this.#fromEarlierRun || !this.mutations?.length) {
      return false
    }
    // A watched worker with no page yet shows its own screenshot, or the page followed before stays up under its test's name.
    const worker = workerOf(this.watched)
    return (
      worker === undefined ||
      !this.#liveFollow.following ||
      this.mutations.some((m) => workerOf(m) === worker)
    )
  }

  /**
   * The phone the capture was taken on.
   *
   * A web page is only part of the screen, so the phone's status bar and its
   * browser's address go around it. A native app's picture is the whole screen
   * already, and so is one Appium takes of a web session. A phone lying on its
   * side keeps the browser window, which has its shape.
   */
  get #phone(): Phone | undefined {
    const device = this.metadata?.device
    if (!device) {
      return undefined
    }
    if (!this.#replays && !this.metadata?.url) {
      const size =
        this.#captureSize ??
        (this.metadata?.viewport ? null : unmeasuredPhone(device))
      return size ? { device, size } : undefined
    }
    const viewport = this.metadata?.viewport
    const page =
      viewport?.width && viewport.height ? viewport : unmeasuredPhone(device)
    if (isSideways(page)) {
      return undefined
    }
    const picture = this.#replays ? null : this.#captureSize
    if (picture && !picturesPageOnly(picture, page)) {
      return picture.height > picture.width
        ? { device, size: picture }
        : undefined
    }
    const bars = phoneBars(device, page)
    return { device, size: screenOf(page, bars), bars, page }
  }

  /** The phone drawn around the capture; a recording has none, as its player has controls of its own under the picture. */
  get #onPhone(): Phone | undefined {
    return this.#viewMode === 'video' ? undefined : this.#phone
  }

  /** The room its holder keeps for the bars of other browsers. */
  get #behind(): string {
    return this.style.getPropertyValue('--behind')
  }

  /** On the next frame, once a change is laid out, but for one that is already. */
  #setIframeSize(laidOut = false) {
    if (!this.section || !this.header) {
      return
    }
    const fit = this.#onPhone
      ? () => this.#sizeToPhone()
      : this.#fitToViewport()
    const fitAndGlide = () => {
      fit?.()
      if (this.section) {
        const { offsetTop: top, offsetWidth: width } = this.section
        const room = this.#behind
        if (this.#place && this.#place.room !== room) {
          glide(this.section, this.#place)
        }
        this.#place = { top, width, room }
      }
    }
    if (laidOut) {
      fitAndGlide()
    } else {
      requestAnimationFrame(fitAndGlide)
    }
  }

  /** What brings the browser frame to the page's shape; none for one that keeps the whole pane. */
  #fitToViewport(): (() => void) | undefined {
    if (!this.section) {
      return undefined
    }
    this.screen?.style.removeProperty('width')
    // A recording is of that same page, so the browser frame keeps its size when the view changes to it.
    if (this.#viewMode === 'video' && this.metadata?.device) {
      this.section.style.width = '100%'
      this.section.style.height = '100%'
      return undefined
    }
    return this.#sizeSnapshotToViewport()
  }

  /** Shapes the frame to the phone rather than to the pane, as large as the pane holds it. */
  #sizeToPhone() {
    const phone = this.#onPhone
    // The mode can flip between scheduling and firing, and the view it flips
    // to is sized at once: this must not land after it.
    if (!this.section || !this.header || !this.screen || !phone) {
      return
    }
    const host = getComputedStyle(this)
    const body = getComputedStyle(this.screen)
    const pane = this.getBoundingClientRect()
    const width = Math.max(0, pane.width - edgeInset(host, 'Left', 'Right'))
    const insetX = edgeInset(body, 'Left', 'Right')
    const gap = parseFloat(getComputedStyle(this.section).rowGap) || 0
    const frame = deviceFrameSize(
      {
        width,
        height: Math.max(0, pane.height - edgeInset(host, 'Top', 'Bottom'))
      },
      phone.size,
      {
        headerHeight: this.header.offsetHeight + gap,
        insetX,
        insetY: edgeInset(body, 'Top', 'Bottom')
      }
    )
    this.section.style.width = `${Math.max(frame.width, Math.min(width, MIN_PHONE_HEADER_WIDTH))}px`
    this.section.style.height = `${frame.height}px`
    this.screen.style.width = `${frame.width}px`
    const screen = frame.width - insetX
    const shape = phone.size.height / phone.size.width
    this.screen.style.setProperty(
      '--screen',
      `${screen * Math.min(1, shape)}px`
    )
    if (phone.page) {
      const { width: pageWidth, height } = phone.page
      this.#scaleReplayIframe(pageWidth, height, screen / pageWidth)
      this.#paintBars()
      this.#redrawOverlay()
    }
  }

  /** The phone's bars take the page's own colour, as its browser gives them. */
  #paintBars() {
    const page = this.iframe?.contentDocument
    const colour = [page?.body, page?.documentElement]
      .map((el) => el && getComputedStyle(el).backgroundColor)
      .find((value) => value && !/, 0\)$/.test(value))
    this.screen?.style.setProperty('--page', colour || '#fff')
  }

  #sizeSnapshotToViewport(): (() => void) | undefined {
    const metadata = this.metadata
    if (!this.section || !this.header || !metadata) {
      return undefined
    }

    // viewport may not be serialized yet (race between metadata message and
    // first resize event), or may arrive without dimensions — fall back to
    // sensible defaults so we never throw.
    const viewport = metadata.viewport as
      { width?: number; height?: number } | undefined
    const viewportWidth = viewport?.width || 1280
    const viewportHeight = viewport?.height || 800
    if (!viewportWidth || !viewportHeight) {
      return undefined
    }

    // Defer to next frame so we read post-reflow dimensions on resize events.
    // NB: we deliberately do NOT clear the iframe's inline style first — the rAF
    // below overwrites every property it sets, so the iframe keeps its prior
    // (correct) transform until then. Clearing synchronously here made it paint
    // one frame un-scaled → a zoom flicker on every replayed frame during
    // playback, and let the overlay measure a collapsed/narrow layout.
    return () => {
      if (!this.section || !this.header) {
        return
      }
      const frameSize = this.getBoundingClientRect()
      const headerHeight = this.header.offsetHeight
      const hostStyle = getComputedStyle(this)

      // getBoundingClientRect returns the padding-box; subtract host padding
      // so a height-limited scale doesn't push section.width past the edge.
      const padX =
        parseFloat(hostStyle.paddingLeft || '0') +
        parseFloat(hostStyle.paddingRight || '0')
      const padY =
        parseFloat(hostStyle.paddingTop || '0') +
        parseFloat(hostStyle.paddingBottom || '0')

      const effectiveViewportH = viewportHeight

      const availW = Math.max(0, frameSize.width - padX)
      const availH = Math.max(0, frameSize.height - padY - headerHeight)
      const scale = Math.max(
        0,
        Math.min(availW / viewportWidth, availH / effectiveViewportH)
      )

      // The frame hugs the page, so nothing empty is drawn beside it; a narrow page still leaves room for the address bar.
      this.section.style.width = `${Math.max(
        viewportWidth * scale,
        Math.min(availW, MIN_BROWSER_FRAME_WIDTH)
      )}px`
      this.section.style.height = `${viewportHeight * scale + headerHeight}px`

      // Iframe absent in screenshot/video modes — section sizing above still runs.
      this.#scaleReplayIframe(viewportWidth, viewportHeight, scale)
      // Layout is now settled — the one moment element rects are reliable, so
      // the overlay boxes track the replayed DOM after every step and resize.
      this.#redrawOverlay()
    }
  }

  /** Scale the DOM-replay iframe to the captured viewport. Content taller than
   *  the viewport scrolls INSIDE the iframe — a native page scrollbar at the
   *  page's own edge, like a real browser window — so the player adds no outer
   *  scroll surface and no gutter can appear beside the page. Centering is the
   *  wrapper's job (align-items), so the iframe sits at 0,0 inside the sizer. */
  #scaleReplayIframe(
    viewportWidth: number,
    viewportHeight: number,
    scale: number
  ) {
    // The page before lies on the next one, at the same size.
    for (const { style } of this.renderRoot.querySelectorAll('iframe')) {
      style.width = `${viewportWidth}px`
      style.height = `${viewportHeight}px`
      style.transformOrigin = '0 0'
      style.transform = `scale(${scale})`
      style.left = '0px'
      style.top = '0px'
    }
    const sizer = this.iframe?.parentElement
    if (sizer) {
      sizer.style.width = `${viewportWidth * scale}px`
      sizer.style.height = `${viewportHeight * scale}px`
    }
  }

  /** The room for other browsers changed: the page glides from where it was, before it is painted elsewhere. */
  #handleResize = () =>
    this.#setIframeSize(
      Boolean(this.#place) && this.#place?.room !== this.#behind
    )

  #stopFollowing() {
    this.#toFollow = false
    this.#liveFollow.stop()
  }

  #handleMutationSelect = (event: Event) => {
    this.#stopFollowing()
    const entry = (event as CustomEvent<TraceMutation>).detail
    this.#queue(() => this.#renderBrowserState(entry))
  }

  #handleShowCommand = (event: Event) => {
    this.#stopFollowing()
    const command = (event as CustomEvent<{ command?: CommandLog }>).detail
      ?.command
    this.#queue(() => this.#renderCommandScreenshot(command))
  }

  /** Runs `task` after the steps already queued; one that fails is logged, so the steps after it still run. */
  #queue(task: () => Promise<void>) {
    this.#following = this.#following
      .then(task)
      .catch((error: unknown) =>
        console.warn('Failed to render the preview', error)
      )
  }

  // Before render, so a followed run's list skips the first-capture render that `render()` gives every other list.
  willUpdate(changed: PropertyValues) {
    super.willUpdate(changed)
    if (changed.has('recordings')) {
      this.#recordingsChanged(
        changed.get('recordings') as Recording[] | undefined
      )
    }
    // A trace in the player starts at its first capture and never follows.
    const player = Boolean(this.archive) || Boolean(this.frames?.length)
    this.#liveFollow.observe(this.mutations ?? [], !player)
    if (changed.has('follows')) {
      this.#toFollow = this.follows
    }
    // The step it was on can be of a test that does not run again.
    if (
      this.#toFollow &&
      changed.has('watched') &&
      workerOf(this.watched) !== undefined
    ) {
      this.#toFollow = false
      this.#liveFollow.start()
    }
    if (this.#liveFollow.following) {
      this.#fromEarlierRun = false
      this.#screenshotData = null
    }
    this.#leaveRecordingWhenTheRunGoesOn()
  }

  #leaveRecordingWhenTheRunGoesOn() {
    if (this.#actionsAtRecording === undefined) {
      return
    }
    const actions = this.commands?.length ?? 0
    if (actions > this.#actionsAtRecording) {
      this.#setViewMode('snapshot')
    } else {
      this.#actionsAtRecording = actions
    }
  }

  #quietCheck?: ReturnType<typeof setTimeout>

  #followLatest() {
    clearTimeout(this.#quietCheck)
    // Once the page has turned it asks again.
    if (
      !this.#liveFollow.following ||
      !this.isConnected ||
      this.#turns.turning
    ) {
      return
    }
    const { own: mutations, waiting } = this.#liveFollow.page(
      this.mutations ?? [],
      Date.now(),
      workerOf(this.watched)
    )
    if (waiting) {
      // Nothing else may ever change, and the page to move to is already here.
      this.#quietCheck = setTimeout(() => this.#followLatest(), QUIET_MS)
    }
    const step = this.#liveFollow.next(mutations, this.iframe)
    if (step) {
      this.#queue(() => this.#applyFollow(mutations, step))
    }
  }

  async #applyFollow(mutations: readonly TraceMutation[], step: FollowStep) {
    if (!this.#liveFollow.following) {
      return
    }
    if (step.rebuild) {
      return this.#renderBrowserState(mutations[step.to])
    }
    const url = await replayMutations(mutations, step.from, step.to, (m) =>
      this.#handleMutation(m)
    )
    if (url) {
      this.#activeUrl = url
    }
    this.#onReplayed(mutations[step.to])
    this.requestUpdate()
  }

  #onReplayed(at: TraceMutation) {
    this.#replayed = { at, in: this.iframe?.contentDocument }
    void this.#handoff.drawn()
    void this.#turns.drawn()
  }

  /** Its page would show without its styles at first, in place of the one on screen. */
  async #turnTo(root: TraceMutation) {
    const shown = this.#replayed?.at
    if (
      this.iframe &&
      shown &&
      this.#handoff.there &&
      (this.#liveFollow.following || workerOf(shown) !== workerOf(root))
    ) {
      this.#replayed = undefined
      await this.#turns.turn()
      this.#liveFollow.moveTo(this.iframe)
    }
  }

  /** Firefox swaps a new frame's first document for another one once it loads, and what was drawn goes with it. */
  #onFrameLoad = () => {
    const replayed = this.#replayed
    if (replayed && replayed.in !== this.iframe?.contentDocument) {
      this.#queue(() => {
        const at = this.#replayed?.at
        // Drawn again where it was, not in the other frame, which would load anew too.
        this.#replayed = undefined
        return this.#renderBrowserState(at)
      })
    }
  }

  async #handleMutation(mutation: TraceMutation) {
    if (!this.iframe) {
      await this.updateComplete
    }
    if (isDocumentRoot(mutation)) {
      await this.#turnTo(mutation)
    }
    this.#replay.apply(mutation)
  }

  /** One that arrives while the page is open is shown at once; a run that starts has none. */
  #recordingsChanged(before: readonly Recording[] | undefined): void {
    const { length } = this.recordings
    this.#activeVideoIdx = Math.max(0, length - 1)
    if (!length) {
      this.#viewMode = 'snapshot'
    } else if (
      this.hasUpdated &&
      !this.several &&
      length > (before?.length ?? 0)
    ) {
      this.#viewMode = 'video'
      this.#actionsAtRecording = this.commands?.length ?? 0
    }
  }

  #setViewMode(mode: 'snapshot' | 'video') {
    this.#viewMode = mode
    this.#actionsAtRecording = undefined
    this.requestUpdate()
  }

  #setActiveVideo(idx: number) {
    this.#activeVideoIdx = idx
    this.requestUpdate()
  }

  get #activeVideo(): Recording | undefined {
    return this.recordings[this.#activeVideoIdx]
  }

  /** URL of the currently selected video, or null when no videos exist. */
  get #activeVideoUrl(): string | null {
    return this.#activeVideo
      ? `/api/video/${this.#activeVideo.sessionId}`
      : null
  }

  /** Recording window of the active video — feeds the scrubber's markers. */
  get #activeRecording(): { startTime?: number; duration?: number } {
    const { startTime, duration } = this.#activeVideo ?? {}
    return { startTime, duration }
  }

  /** URL for the address bar: in video mode the selected recording's page URL
   *  (looked up by its sessionId), else the snapshot's resolved URL. */
  get #displayUrl(): string | undefined {
    if (this.#viewMode === 'video') {
      const sessionId = this.#activeVideo?.sessionId
      const sessionUrl = sessionId
        ? this.metadataBySession?.[sessionId]?.url
        : undefined
      return sessionUrl ?? this.#activeUrl ?? this.metadata?.url
    }
    return this.#activeUrl
  }

  async #renderCommandScreenshot(command?: CommandLog) {
    this.#fromEarlierRun = Boolean(
      command &&
      !this.commands?.some(({ timestamp }) => timestamp === command.timestamp)
    )
    this.#screenshotData = this.#screenshotForCommand(command)
    void this.#playerFrames.show(
      this.frames ?? [],
      this.archive,
      this.#screenshotData ? undefined : command
    )
    const own = besideWorkersOf([command])
    const commands = (this.commands ?? []).filter(own)
    const mutations = (this.mutations ?? []).filter(own)
    // Follow the selected command's page in the address bar — commands carry no
    // URL, so resolve it from the navigation active at the command's time.
    if (command) {
      this.#activeUrl = this.#fromEarlierRun
        ? undefined
        : (commandPageUrl(command, commands, mutations) ?? this.#activeUrl)
    }
    // Switch to snapshot mode so the command snapshot is visible instead of the
    // video, and let that render LAND before replaying into it. In video mode
    // `#renderViewport` renders the player and no iframe at all, so a replay
    // issued here targeted an element that did not exist yet: the pane stayed
    // blank until the row was clicked a second time, by which point the render
    // this method requested had finally created the iframe. A recording arriving
    // switches the view on its own (`#handleScreencastReady`), so the very first
    // row clicked after any run with a screencast hit it.
    this.#setViewMode('snapshot')
    await this.updateComplete
    // DOM time-travel: rebuild the iframe DOM to the command's RESULT state (see
    // #mutationForCommand). The await above has already rendered the screenshot
    // fallback, so only the replay is left to do.
    const target = mutationForCommand(command, commands, mutations)
    if (target && !this.#fromEarlierRun) {
      await this.#renderBrowserState(target)
    }
  }

  // View-mode flips swap the iframe with <img>/<video> and don't fire resize.
  updated() {
    // Drives the host-padding rule above. An attribute rather than a style:
    // the padding is `!important` in the component's own sheet, so only
    // another rule in that sheet can win.
    this.toggleAttribute('device-frame', Boolean(this.metadata?.device))
    this.#setIframeSize()
    this.#followLatest()
  }

  #clearHighlight() {
    this.iframe?.contentDocument
      ?.querySelector(`.${MUTATION_SELECTOR}`)
      ?.remove()
  }

  /** Draw the outline box over an element in the replayed iframe. Takes any DOM
   *  element — the text-locator resolver matches on content, so what it finds
   *  need not be an `HTMLElement`. Spelled `globalThis.Element` because the Lit
   *  base class imported here shadows the DOM one. */
  #outline(el: globalThis.Element) {
    const docEl = this.iframe?.contentDocument
    if (!docEl) {
      return
    }
    centreInPage(el)
    const rect = el.getBoundingClientRect()
    const scrollY = this.iframe?.contentWindow?.scrollY || 0
    const scrollX = this.iframe?.contentWindow?.scrollX || 0

    const highlight = document.createElement('div')
    highlight.setAttribute('class', MUTATION_SELECTOR)
    highlight.setAttribute(
      'style',
      `position: absolute; background: #38bdf8; outline: 2px dotted red; opacity: .2; top: ${scrollY + rect.top}px; left: ${scrollX + rect.left}px; width: ${rect.width}px; height: ${rect.height}px; z-index: 10000;`
    )
    this.#clearHighlight()
    docEl.body.appendChild(highlight)
  }

  #highlightMutation = (event: Event) => {
    const mutation = (event as CustomEvent<TraceMutation | null>).detail
    if (!mutation) {
      this.#clearHighlight()
      return
    }
    const el = mutation.target ? this.#replay.query(mutation.target) : undefined
    if (el) {
      this.#outline(el)
    }
  }

  /** Outline the element for an a11y-tree locator. Resolved through the same
   *  resolver the forward direction (the element overlay) uses, because the tree
   *  captures text-matched elements as XPath (`//button[contains(., "Login")]`)
   *  that querySelector cannot parse. */
  #highlightBySelector = (ev: Event) => {
    const detail = (ev as CustomEvent<{ selector?: string } | null>).detail
    const docEl = this.iframe?.contentDocument
    if (!docEl) {
      return
    }
    this.#clearHighlight()
    if (!detail?.selector) {
      return
    }
    const el = resolveTestSelector(docEl, detail.selector)
    if (el) {
      this.#outline(el)
    }
  }

  /** Distinct target selectors the test interacted with (each command's first
   *  arg), in order. querySelector filters non-element args (URLs, matcher
   *  strings) at draw time, so this stays permissive. */
  #testSelectors(): string[] {
    const seen = new Set<string>()
    for (const command of this.commands ?? []) {
      // Prefer the captured locator: an assertion's args carry its expected
      // value, not the element it targeted (e.g. `#flash`).
      const arg = command.selector ?? command.args?.[0]
      if (typeof arg === 'string' && arg) {
        seen.add(arg)
      }
    }
    return [...seen]
  }

  // Draws immediately — call only once the iframe has laid out (the sizing rAF
  // in #sizeSnapshotToViewport is the one point that holds for both a replay and
  // a resize; reading element rects any earlier yields pre-layout positions).
  #redrawOverlay() {
    this.selectorTester?.refresh()
    if (!this.#overlayOn) {
      clearElementOverlay(this.iframe)
      return
    }
    const outlined = drawElementOverlay(this.iframe, this.#testSelectors(), {
      onPick: (selector, label) => this.#pickElement(selector, label),
      onHover: (selector, label) => this.#revealA11yRow(selector, label),
      onLeave: () => this.#revealA11yRow()
    })
    if (outlined !== this.#outlined) {
      this.#outlined = outlined
      this.requestUpdate()
    }
  }

  /** Clicking a box: copy the locator, open the A11y tab, and pin its row. */
  #pickElement(selector: string, label: string) {
    this.#copyLocator(selector)
    window.dispatchEvent(
      new CustomEvent(OPEN_DOCK_TAB_EVENT, { detail: { label: 'A11y' } })
    )
    this.#revealA11yRow(selector, label, true)
  }

  /** Reverse link: ask the A11y tab to highlight the matching row — by selector,
   *  falling back to the element's accessible name. `pin` keeps it highlighted
   *  (click) rather than clearing on mouse-out (hover). */
  #revealA11yRow(selector?: string, label?: string, pin = false) {
    window.dispatchEvent(
      new CustomEvent('a11y-reveal', {
        detail: selector ? { selector, label, pin } : null
      })
    )
  }

  #toggleOverlay() {
    if (this.#viewMode === 'video') {
      this.#setViewMode('snapshot')
    }
    this.#overlayOn = !this.#overlayOn
    this.#redrawOverlay()
    this.requestUpdate()
  }

  #copyLocator(selector: string) {
    navigator.clipboard?.writeText(selector).catch(() => {})
  }

  async #renderBrowserState(mutationEntry?: TraceMutation) {
    if (!this.mutations?.length) {
      return
    }
    const mutations = this.mutations.filter(
      besideWorkersOf([mutationEntry ?? this.mutations[0]])
    )

    const mutationIndex = mutationEntry ? mutations.indexOf(mutationEntry) : 0
    this.#replay.reset()
    const rootIndex = documentRootIndex(mutations, mutationIndex)
    this.#activeUrl =
      mutations[rootIndex].url || this.metadata?.url || 'unknown'
    await replayMutations(mutations, rootIndex, mutationIndex, (m) =>
      this.#handleMutation(m)
    )

    /**
     * scroll changed element into view
     */
    const mutation = mutations[mutationIndex]
    this.#onReplayed(mutation)
    if (mutation.target) {
      const el = this.#replay.query(mutation.target)
      if (el) {
        centreInPage(el)
      }
    }

    // The replay wiped any overlay boxes; the requestUpdate below runs updated()
    // → #sizeSnapshotToViewport, whose settled rAF redraws them post-layout.
    this.requestUpdate()
  }

  /** Screenshot for the selected command. Assertions (and other snapshot-less
   *  commands) carry none, so fall back to the nearest PRECEDING command's frame
   *  — the page state the assertion observed — instead of a blank preview. */
  #screenshotForCommand(command?: CommandLog): string | null {
    if (!command) {
      return null
    }
    // This run's pictures say nothing of a step of the one before.
    if (command.screenshot || this.#fromEarlierRun) {
      return command.screenshot ?? null
    }
    const cmds = (this.commands ?? []).filter(besideWorkersOf([command]))
    const idx = cmds.indexOf(command)
    for (let i = (idx === -1 ? cmds.length : idx) - 1; i >= 0; i--) {
      if (cmds[i].screenshot) {
        return cmds[i].screenshot!
      }
    }
    return null
  }

  /** Latest screenshot from any command — auto-updates the preview as tests run. */
  get #latestAutoScreenshot(): string | null {
    if (!this.commands?.length || this.#fromEarlierRun) {
      return null
    }
    const own = besideWorkersOf([this.watched])
    for (let i = this.commands.length - 1; i >= 0; i--) {
      if (this.commands[i].screenshot && own(this.commands[i])) {
        return this.commands[i].screenshot!
      }
    }
    return null
  }

  #handleTrySelector = (event: Event) => {
    this.#setViewMode('snapshot')
    // After the step just selected has replaced the page, which would lose the scroll to the match.
    this.#queue(() => this.#trySelector((event as CustomEvent<string>).detail))
  }

  async #trySelector(selector: string | undefined) {
    this.#triedSelector = selector
    // An open bar holds what was typed since, so the binding alone would miss the same selector asked for again.
    if (this.selectorTester && selector !== undefined) {
      this.selectorTester.selector = selector
    }
    this.requestUpdate()
    await this.updateComplete
    if (selector === undefined) {
      this.selectorTool?.focus()
    } else {
      await this.selectorTester?.focusInput()
    }
  }

  /** The next element clicked on the page fills the selector bar, which opens for it. */
  async #pickOnPage() {
    if (this.#viewMode === 'video') {
      this.#setViewMode('snapshot')
      await this.updateComplete
    }
    if (this.#triedSelector === undefined) {
      await this.#trySelector('')
    }
    this.selectorTester?.togglePicking()
  }

  #renderSelectorTester() {
    return this.#triedSelector === undefined || this.#viewMode === 'video'
      ? nothing
      : html`<wdio-devtools-selector-tester
          .page=${() => this.iframe?.contentDocument}
          .selector=${this.#triedSelector}
          .runner=${this.metadata?.runner}
          @picking=${() => this.requestUpdate()}
          @selector=${(event: Event) => {
            this.#triedSelector = (
              event.target as DevtoolsSelectorTester
            ).selector
          }}
          @close=${() => void this.#trySelector(undefined)}
        ></wdio-devtools-selector-tester>`
  }

  /** The tools that read the replayed page, shown only when there is one. */
  #renderPageTools(replays: boolean) {
    if (!replays) {
      return nothing
    }
    return html`<div class="page-tools">
      <output
        >${
          this.#overlayOn && !this.#outlined
            ? 'The test used nothing that is on this page'
            : nothing
        }</output
      >
      <button
        class="page-tool pick"
        title="Click an element to get its locator, or type a selector to try it"
        aria-pressed=${Boolean(this.selectorTester?.picking)}
        @click=${() => void this.#pickOnPage()}
      >
        <icon-mdi-eyedropper aria-hidden="true"></icon-mdi-eyedropper>Pick
      </button>
      <button
        class="page-tool"
        title="Outline the elements the test used"
        aria-label="Outline the elements the test used"
        aria-pressed=${this.#overlayOn}
        @click=${() => this.#toggleOverlay()}
      >
        <icon-mdi-select-multiple></icon-mdi-select-multiple>
      </button>
    </div>`
  }

  #renderViewToggle() {
    if (this.recordings.length === 0) {
      return nothing
    }
    return html`
      <div class="view-toggle">
        <button
          class=${this.#viewMode === 'snapshot' ? 'active' : ''}
          aria-pressed=${this.#viewMode === 'snapshot'}
          @click=${() => this.#setViewMode('snapshot')}
        >
          Snapshot
        </button>
        <button
          class=${this.#viewMode === 'video' ? 'active' : ''}
          aria-pressed=${this.#viewMode === 'video'}
          @click=${() => this.#setViewMode('video')}
        >
          Screencast
        </button>
        ${
          this.recordings.length > 1
            ? html`<select
                class="compact-select video-select"
                aria-label="Recording"
                ?disabled=${this.#viewMode !== 'video'}
                @change=${(e: Event) => {
                  this.#setActiveVideo(
                    Number((e.target as HTMLSelectElement).value)
                  )
                  this.#setViewMode('video')
                }}
              >
                ${this.recordings.map(
                  (_v, i) =>
                    html`<option
                      value=${i}
                      ?selected=${this.#activeVideoIdx === i}
                    >
                      Recording ${i + 1}
                    </option>`
                )}
              </select>`
            : nothing
        }
      </div>
    `
  }

  /** The page in the view chosen, under a skeleton until it can be seen. */
  #renderViewport(replays: boolean) {
    const recording = this.#viewMode === 'video' && this.#activeVideoUrl
    const page = recording
      ? this.#renderRecording(recording)
      : this.#renderSnapshot(replays)
    if (recording || !page || this.#isPageless(replays)) {
      this.#handoff.restart()
      this.#turns.end()
    }
    if (!page && this.#pictureless) {
      return html`<wdio-devtools-placeholder
        class="min-h-0"
        heading="No picture of this page"
        description="The trace holds neither the page nor a screenshot here. The panels below still have its actions, requests and console."
      ></wdio-devtools-placeholder>`
    }
    return html`<div class="view">
      ${page ?? nothing}
      <wdio-devtools-placeholder
        layout="page"
        over
        ?done=${recording || this.#handoff.there}
      ></wdio-devtools-placeholder>
    </div>`
  }

  /** Only a trace read whole can say that no picture will come. */
  get #pictureless(): boolean {
    return (
      Boolean(this.archive) &&
      (!this.frames?.length || this.#playerFrames.missing)
    )
  }

  #renderRecording(src: string) {
    const rec = this.#activeRecording
    return html`<div class="iframe-wrapper">
      <wdio-devtools-screencast-player
        src=${src}
        .startTime=${rec.startTime}
        .duration=${rec.duration}
      ></wdio-devtools-screencast-player>
    </div>`
  }

  /** The step's screenshot, which arrives with the page, over a replay whose stylesheets the tested site is still sending. */
  #renderStandIn() {
    const latest = this.#liveFollow.following
      ? this.#latestAutoScreenshot
      : null
    const src = this.#pictureOf(this.#screenshotData ?? latest)
    return src && !this.#handoff.styled && !this.covered
      ? html`<img
          class="stand-in"
          src="${src}"
          alt=""
          @load="${this.#handoff.seen}"
        />`
      : nothing
  }

  #pictureOf(screenshot: string | null): string | null {
    return screenshot
      ? `data:${imageMime(screenshot)};base64,${screenshot}`
      : this.#playerFrames.current
  }

  #renderFrame(frame: number) {
    const { frame: next, covered } = this.#turns
    if (frame !== next && !covered) {
      return nothing
    }
    return html`<iframe
      class="origin-top-left ${frame === next ? '' : 'before'}"
      sandbox="allow-same-origin"
      title="The page at the selected action"
      ?inert="${frame !== next}"
      @load="${this.#onFrameLoad}"
    ></iframe>`
  }

  /** The browser in front has nothing to show yet: its skeleton comes up over the page of the one before. */
  #isPageless(replays: boolean): boolean {
    return (
      !replays &&
      this.several &&
      this.#liveFollow.following &&
      Boolean(this.iframe) &&
      !this.#latestAutoScreenshot
    )
  }

  #renderSnapshot(replays: boolean) {
    // DOM replay is the primary snapshot whenever the trace carries mutations:
    // #renderBrowserState reconstructs the iframe DOM at the selected command's
    // time, so points without a captured frame (assertions, static waits) still
    // show the real page instead of a blank/stale screenshot.
    if (replays || this.#isPageless(replays)) {
      return html`<div
        class="iframe-wrapper iframe-wrapper--replay"
        ?inert="${!replays}"
      >
        <div class="iframe-sizer">
          ${[0, 1].map((frame) => this.#renderFrame(frame))}
        </div>
        ${this.#renderStandIn()}
      </div>`
    }
    // No mutation stream (DOM-less / foreign trace): fall back to the selected
    // command's screenshot, a player trace's frame for it, then the latest
    // available frame.
    const src = this.#pictureOf(
      this.#screenshotData ?? this.#latestAutoScreenshot
    )
    return src
      ? html`<div class="iframe-wrapper">
          <div
            class="screenshot-overlay"
            style="position:relative;flex:1;min-height:0;"
          >
            <img
              src="${src}"
              alt="The page at the selected action"
              @load="${this.#handoff.seen}"
              @error="${this.#handoff.seen}"
            />
          </div>
        </div>`
      : undefined
  }

  render() {
    // A list seen whole starts at its first capture; a live run's follows its newest one (`#followLatest`).
    if (
      !this.#liveFollow.following &&
      this.mutations &&
      this.mutations.length &&
      !this.#activeUrl &&
      !this.#fromEarlierRun
    ) {
      this.#setIframeSize()
      this.#renderBrowserState()
    }
    const replays = this.#replays
    if (this.#isPageless(replays)) {
      this.#activeUrl = undefined
    }
    const phone = this.#phone
    const onPhone = this.#onPhone
    const tools = html`${this.#renderPageTools(replays)}${this.#renderViewToggle()}`
    const tester = replays ? this.#renderSelectorTester() : nothing
    return html`
      <section class="${onPhone ? 'on-phone' : ''}">
        <slot name="behind"></slot>
        ${
          phone
            ? renderDeviceChrome(phone.device, tools, tester)
            : renderBrowserChrome(this.#displayUrl, tools, tester)
        }
        ${renderScreen(
          this.#renderViewport(replays),
          onPhone,
          this.#displayUrl
        )}
      </section>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: DevtoolsBrowser
  }
}
