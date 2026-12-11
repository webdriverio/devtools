import { Element } from '@core/element'
import scrollbarStyles from '@core/scrollbars.css?inline'
import { html, nothing, type PropertyValues } from 'lit'
import { consume } from '@lit/context'
import { snapshotStyles } from './snapshot-styles.js'
import { compactSelectStyles } from '../shared-styles.js'
import { renderBrowserChrome } from './browser-chrome.js'
import {
  deviceFrameSize,
  edgeInset,
  renderDeviceChrome
} from './device-frame.js'
import {
  drawElementOverlay,
  clearElementOverlay,
  resolveTestSelector
} from './element-overlay.js'
import { commandPageUrl } from './url-at-timestamp.js'
import { LiveFollow, type FollowStep } from './live-follow.js'
import { mutationForCommand } from './mutation-at-command.js'
import { booleanAttributeOn, isBooleanAttribute } from './boolean-attribute.js'

import { render } from 'preact'
import { customElement, query } from 'lit/decorators.js'
import { replayDocument, transform } from './vnode-transform.js'
import { archivedResources } from './archived-resources.js'
import { PlayerFrames } from './player-frame.js'
import { isUnsafeReplayAttribute } from './replay-safety.js'
import type { SimplifiedVNode } from '@wdio/devtools-script/types'
// Type-only, like the `script/types` import above: the collector owns the
// characterData wire shape (parent ref + child index), so the replay reads it
// from the same declaration that produces it.
import type { TextMutation } from '@wdio/devtools-script/mutations.js'
import {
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
  type PlayerArchive
} from '../../controller/context.js'
import { OPEN_DOCK_TAB_EVENT } from '../../controller/constants.js'
import type {
  DeviceInfo,
  Metadata,
  MetadataBySession
} from '@wdio/devtools-shared'

import '../placeholder.js'
import './screencast-player.js'
import '~icons/mdi/cursor-default-click-outline.js'

const MUTATION_SELECTOR = '__mutation-highlight__'

/** A characterData mutation the collector could address. Older traces (and any
 *  producer that only sets `target`) carry no `childIndex`, and there is no
 *  child to patch without one — patching the parent instead would delete its
 *  element children. */
function isAddressedText(mutation: TraceMutation): mutation is TextMutation {
  return (
    typeof mutation.target === 'string' &&
    typeof mutation.childIndex === 'number'
  )
}

const textChildren = (el: Node) =>
  Array.from(el.childNodes).filter(
    (node): node is Text => node.nodeType === Node.TEXT_NODE
  )

declare global {
  interface WindowEventMap {
    'screencast-ready': CustomEvent<{
      sessionId: string
      startTime?: number
      duration?: number
    }>
  }
}

const COMPONENT = 'wdio-devtools-browser'
@customElement(COMPONENT)
export class DevtoolsBrowser extends Element {
  #vdom = document.createDocumentFragment()
  /** Fields a field-state record has written the `value` PROPERTY of, which is
   *  what separates a dirty replayed field from a pristine one. Weak, and every
   *  replay rebuilds the document, so entries die with the elements they key. */
  #fieldStateApplied = new WeakSet<HTMLElement>()
  #activeUrl?: string
  /** Live: keeps the preview on the newest page until a row is selected. */
  #liveFollow = new LiveFollow()
  /** Follow steps and selections, one at a time: each rebuilds the shared `#vdom`. */
  #following: Promise<void> = Promise.resolve()
  /** Base64 PNG of the screenshot for the currently selected command, or null. */
  #screenshotData: string | null = null
  /** A player trace's frame for the selected command, read from its zip. */
  #playerFrames = new PlayerFrames(() => this.requestUpdate())
  /**
   * All recorded videos received from the backend, in arrival order. A new
   * entry is pushed for every browser session (initial + after every
   * reloadSession() call). `startTime`/`duration` (recording first-frame
   * timestamp and total span in ms) drive the scrubber's action markers.
   */
  #videos: Array<{
    sessionId: string
    url: string
    startTime?: number
    duration?: number
  }> = []
  /** Index into #videos of the currently displayed video. */
  #activeVideoIdx = 0
  /**
   * Which view is active in the browser panel.
   * 'video'    — always show the screencast player (default when a recording exists)
   * 'snapshot' — show DOM mutations replay and per-command screenshots
   */
  #viewMode: 'snapshot' | 'video' = 'snapshot'
  /** When on, outline the elements the test interacted with (their command
   *  target selectors) on the replayed page; click a box to copy its locator. */
  #overlayOn = false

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

  static styles = [...Element.styles, compactSelectStyles, snapshotStyles]

  @query('iframe')
  iframe?: HTMLIFrameElement

  @query('header')
  header?: HTMLIFrameElement

  @query('section')
  section?: HTMLElement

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
      ['screencast-ready', this.#handleScreencastReady]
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

  /**
   * The device a capture was recorded on, once there is an image to shape the
   * frame around — a mobile BROWSER session (Appium driving Chrome on Android)
   * reports a device too, and must keep the browser frame. Two conditions
   * separate them, because either alone is decidable too late:
   *
   * - no DOM. That replay is an iframe laid out at its own captured viewport,
   *   so shaping the frame to a screenshot would fight
   *   `#sizeSnapshotToViewport` for the same box. It is the same signal
   *   `#renderViewport` branches on, so the frame can never disagree with what
   *   is inside it — but mutations arrive in batches, so early in a live run a
   *   browser session has none yet.
   * - no url ON THE METADATA. A native session never issues a navigation, so
   *   it never reports one, while a browser session reports one from its first
   *   navigation — which lands before any DOM batch and closes that window.
   *   Deliberately not `#displayUrl`: that is a display concern, resolved from
   *   the selected command and empty until one is selected.
   */
  get #deviceCapture(): { device: DeviceInfo; size: ImageSize } | null {
    if (this.mutations?.length || this.metadata?.url) {
      return null
    }
    const device = this.metadata?.device
    const size = device ? this.#captureSize : null
    return device && size ? { device, size } : null
  }

  #setIframeSize() {
    if (!this.section || !this.header) {
      return
    }
    // Screencast: let the device frame fill the pane and the video object-fit
    // inside it, so the frame spans the column like the mockup regardless of
    // the captured window's aspect ratio. Snapshot mode keeps its aspect-lock
    // (the DOM-replay iframe is scaled to the captured viewport).
    if (this.#viewMode === 'video') {
      this.section.style.width = '100%'
      this.section.style.height = '100%'
      return
    }
    if (this.#deviceCapture) {
      this.#sizeSectionToDevice()
      return
    }
    this.#sizeSnapshotToViewport()
  }

  /** Shape the frame to the device rather than to the pane. A native capture
   *  reaches the screenshot branch, which fills whatever box it is given — so
   *  in a landscape frame a portrait capture was a narrow strip with ~60% of
   *  the frame backdrop, wrapped in window furniture describing nothing. */
  #sizeSectionToDevice() {
    requestAnimationFrame(() => {
      const capture = this.#deviceCapture
      // The mode can flip between scheduling and firing: `updated()` re-sizes
      // on every view-mode change and the video branch is synchronous, so an
      // unguarded callback lands AFTER it and pins the screencast inside a
      // phone-shaped box until the next resize.
      if (
        !this.section ||
        !this.header ||
        !capture ||
        this.#viewMode === 'video'
      ) {
        return
      }
      const hostStyle = getComputedStyle(this)
      const rect = this.getBoundingClientRect()
      const padX =
        parseFloat(hostStyle.paddingLeft || '0') +
        parseFloat(hostStyle.paddingRight || '0')
      const padY =
        parseFloat(hostStyle.paddingTop || '0') +
        parseFloat(hostStyle.paddingBottom || '0')
      const sectionStyle = getComputedStyle(this.section)
      const frame = deviceFrameSize(
        {
          width: Math.max(0, rect.width - padX),
          height: Math.max(0, rect.height - padY)
        },
        capture.size,
        {
          headerHeight: this.header.getBoundingClientRect().height,
          // Padding AND border: the section is border-box, so both come out of
          // the width and height set on it. Omitting the 2px border left the
          // capture area 4px short per axis and letterboxed it inside a frame
          // that was supposed to be its shape.
          insetX: edgeInset(sectionStyle, 'Left', 'Right'),
          insetY: edgeInset(sectionStyle, 'Top', 'Bottom')
        }
      )
      this.section.style.width = `${frame.width}px`
      this.section.style.height = `${frame.height}px`
    })
  }

  #sizeSnapshotToViewport() {
    const metadata = this.metadata
    if (!this.section || !this.header || !metadata) {
      return
    }

    // viewport may not be serialized yet (race between metadata message and
    // first resize event), or may arrive without dimensions — fall back to
    // sensible defaults so we never throw.
    const viewport = metadata.viewport as
      { width?: number; height?: number } | undefined
    const viewportWidth = viewport?.width || 1280
    const viewportHeight = viewport?.height || 800
    if (!viewportWidth || !viewportHeight) {
      return
    }

    // Defer to next frame so we read post-reflow dimensions on resize events.
    // NB: we deliberately do NOT clear the iframe's inline style first — the rAF
    // below overwrites every property it sets, so the iframe keeps its prior
    // (correct) transform until then. Clearing synchronously here made it paint
    // one frame un-scaled → a zoom flicker on every replayed frame during
    // playback, and let the overlay measure a collapsed/narrow layout.
    requestAnimationFrame(() => {
      if (!this.section || !this.header) {
        return
      }
      const frameSize = this.getBoundingClientRect()
      const headerSize = this.header.getBoundingClientRect()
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
      const availH = Math.max(0, frameSize.height - padY - headerSize.height)
      const scale = Math.max(
        0,
        Math.min(availW / viewportWidth, availH / effectiveViewportH)
      )

      // Keep the frame at full pane size (same as screencast) so toggling
      // between the two modes never resizes it; the replay iframe is scaled to
      // fit and centred horizontally inside the stable frame.
      this.section.style.width = '100%'
      this.section.style.height = '100%'

      // Iframe absent in screenshot/video modes — section sizing above still runs.
      this.#scaleReplayIframe(viewportWidth, viewportHeight, scale)
      // Layout is now settled — the one moment element rects are reliable, so
      // the overlay boxes track the replayed DOM after every step and resize.
      this.#redrawOverlay()
    })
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
    if (!this.iframe) {
      return
    }
    this.iframe.style.width = `${viewportWidth}px`
    this.iframe.style.height = `${viewportHeight}px`
    this.iframe.style.transformOrigin = '0 0'
    this.iframe.style.transform = `scale(${scale})`
    this.iframe.style.left = '0px'
    this.iframe.style.top = '0px'
    const sizer = this.iframe.parentElement
    if (sizer) {
      sizer.style.width = `${viewportWidth * scale}px`
      sizer.style.height = `${viewportHeight * scale}px`
    }
  }

  #handleResize = () => this.#setIframeSize()

  #handleMutationSelect = (event: Event) => {
    this.#liveFollow.stop()
    const entry = (event as CustomEvent<TraceMutation>).detail
    this.#queue(() => this.#renderBrowserState(entry))
  }

  #handleShowCommand = (event: Event) => {
    this.#liveFollow.stop()
    const command = (event as CustomEvent<{ command?: CommandLog }>).detail
      ?.command
    this.#queue(() => this.#renderCommandScreenshot(command))
  }

  /** Runs `task` after the steps already queued; one that fails is logged, so the steps after it still run. */
  #queue(task: () => Promise<void>) {
    this.#following = this.#following
      .then(task)
      .catch((err: Error) =>
        console.warn(`Failed to render the preview: ${err.message}`)
      )
  }

  // Before render, so a followed run's list skips the first-capture render that `render()` gives every other list.
  willUpdate(changed: PropertyValues) {
    super.willUpdate(changed)
    // A trace in the player starts at its first capture and never follows.
    const player = Boolean(this.archive) || Boolean(this.frames?.length)
    this.#liveFollow.observe(this.mutations ?? [], !player)
  }

  /** Live: brings the preview up to the newest mutation as mutations arrive, until a row is selected. */
  #followLatest() {
    const mutations = this.mutations ?? []
    const step = this.#liveFollow.next(mutations, this.iframe)
    if (step) {
      this.#queue(() => this.#applyFollow(mutations, step))
    }
  }

  async #applyFollow(mutations: TraceMutation[], step: FollowStep) {
    if (!this.#liveFollow.following) {
      return
    }
    if (step.rebuild) {
      return this.#renderBrowserState(mutations[step.to])
    }
    for (let i = step.from; i <= step.to; i++) {
      const mutation = mutations[i]
      if (
        mutation.addedNodes.length === 1 &&
        !mutation.target &&
        mutation.url
      ) {
        this.#activeUrl = mutation.url
      }
      await this.#handleMutation(mutation).catch((err) =>
        console.warn(`Failed to render mutation: ${err.message}`)
      )
    }
    this.requestUpdate()
  }

  #handleScreencastReady = (event: Event) => {
    const { sessionId, startTime, duration } = (
      event as CustomEvent<{
        sessionId: string
        startTime?: number
        duration?: number
      }>
    ).detail
    this.#videos.push({
      sessionId,
      url: `/api/video/${sessionId}`,
      startTime,
      duration
    })
    // Always show the latest video and switch to video mode automatically
    this.#activeVideoIdx = this.#videos.length - 1
    this.#viewMode = 'video'
    this.requestUpdate()
  }

  #setViewMode(mode: 'snapshot' | 'video') {
    this.#viewMode = mode
    this.requestUpdate()
  }

  #setActiveVideo(idx: number) {
    this.#activeVideoIdx = idx
    this.requestUpdate()
  }

  /** URL of the currently selected video, or null when no videos exist. */
  get #activeVideoUrl(): string | null {
    return this.#videos[this.#activeVideoIdx]?.url ?? null
  }

  /** Recording window of the active video — feeds the scrubber's markers. */
  get #activeRecording(): { startTime?: number; duration?: number } {
    const v = this.#videos[this.#activeVideoIdx]
    return { startTime: v?.startTime, duration: v?.duration }
  }

  /** URL for the address bar: in video mode the selected recording's page URL
   *  (looked up by its sessionId), else the snapshot's resolved URL. */
  get #displayUrl(): string | undefined {
    if (this.#viewMode === 'video') {
      const sessionId = this.#videos[this.#activeVideoIdx]?.sessionId
      const sessionUrl = sessionId
        ? this.metadataBySession?.[sessionId]?.url
        : undefined
      return sessionUrl ?? this.#activeUrl ?? this.metadata?.url
    }
    return this.#activeUrl
  }

  async #renderCommandScreenshot(command?: CommandLog) {
    this.#screenshotData = this.#screenshotForCommand(command)
    void this.#playerFrames.show(
      this.frames ?? [],
      this.archive,
      this.#screenshotData ? undefined : command
    )
    // Follow the selected command's page in the address bar — commands carry no
    // URL, so resolve it from the navigation active at the command's time.
    if (command) {
      this.#activeUrl =
        commandPageUrl(command, this.commands ?? [], this.mutations ?? []) ??
        this.#activeUrl
    }
    // Switch to snapshot mode so the command snapshot is visible instead of the
    // video, and let that render LAND before replaying into it. In video mode
    // `#renderViewport` renders the player and no iframe at all, so a replay
    // issued here targeted an element that did not exist yet: the pane stayed
    // blank until the row was clicked a second time, by which point the render
    // this method requested had finally created the iframe. A recording arriving
    // switches the view on its own (`#handleScreencastReady`), so the very first
    // row clicked after any run with a screencast hit it.
    this.#viewMode = 'snapshot'
    this.requestUpdate()
    await this.updateComplete
    // DOM time-travel: rebuild the iframe DOM to the command's RESULT state (see
    // #mutationForCommand). The await above has already rendered the screenshot
    // fallback, so only the replay is left to do.
    const target = mutationForCommand(
      command,
      this.commands ?? [],
      this.mutations ?? []
    )
    if (target) {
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

  async #renderNewDocument(doc: SimplifiedVNode, baseUrl: string) {
    render(
      replayDocument(doc, baseUrl, (base) =>
        archivedResources.rewriterFor(base)
      ),
      this.#vdom
    )
  }

  #renderVdom() {
    const doc = this.iframe?.contentDocument
    const docEl = doc?.documentElement
    if (!doc || !docEl) {
      return
    }

    /**
     * remove script tags from application as we are only interested in the static
     * representation of the page
     */
    ;[...this.#vdom.querySelectorAll('script')].forEach((el) => el.remove())

    // importNode into the iframe's document before replaceChild so adoption
    // happens node-by-node in one document: a cross-document graft makes
    // Chromium silently drop body's first element child (the leading flash row).
    const html = this.#vdom.firstElementChild
    if (!html) {
      return
    }
    doc.replaceChild(doc.importNode(html, true), docEl)

    // Player chrome, not captured content: the replayed page's own scrollbars
    // get the app's styling, so they read as part of the mock browser window.
    const scrollbarSheet = doc.createElement('style')
    scrollbarSheet.textContent = scrollbarStyles
    doc.head?.appendChild(scrollbarSheet)

    this.#setIframeSize()
  }

  async #handleMutation(mutation: TraceMutation) {
    if (!this.iframe) {
      await this.updateComplete
    }

    if (mutation.type === 'attributes') {
      return this.#handleAttributeMutation(mutation)
    }
    if (mutation.type === 'childList') {
      return this.#handleChildListMutation(mutation)
    }
    if (mutation.type === 'characterData') {
      return this.#handleCharacterDataMutation(mutation)
    }
  }

  #handleCharacterDataMutation(mutation: TraceMutation) {
    if (!isAddressedText(mutation)) {
      return
    }
    const el = this.#queryElement(mutation.target)
    if (!el) {
      return
    }
    // Patch the addressed node's data only. Assigning `textContent` on the
    // parent would replace ALL of its children — the element ones included.
    const node = this.#textNodeAt(el, mutation)
    if (!node) {
      return
    }
    node.data = archivedResources.textValue(el, mutation.newTextContent || '')
  }

  /** The Text node a characterData mutation addressed. `childIndex` counts the
   *  CAPTURED parent's childNodes, and the replayed parent can hold fewer (the
   *  player strips the page's `<script>` children), so an index that no longer
   *  lands on a text node falls back to the parent's only one — and to nothing
   *  when several make that ambiguous. */
  #textNodeAt(el: HTMLElement, mutation: TextMutation): Text | undefined {
    const addressed = el.childNodes[mutation.childIndex]
    if (addressed?.nodeType === Node.TEXT_NODE) {
      return addressed as Text
    }
    const texts = textChildren(el)
    return texts.length === 1 ? texts[0] : undefined
  }

  #handleAttributeMutation(mutation: TraceMutation) {
    const name = mutation.attributeName
    if (!name) {
      return
    }

    const el = this.#queryElement(mutation.target!)
    if (!el) {
      return
    }

    if (isBooleanAttribute(name)) {
      this.#applyBooleanAttribute(
        el,
        name,
        booleanAttributeOn(name, mutation.attributeValue)
      )
      return
    }

    // An absent value is the capture's removal signal (`mutations.ts` sends
    // undefined where `getAttribute` read null), and `class=""` is not `class`
    // gone: presence-based selectors and `aria-label` semantics both turn on it.
    if (mutation.attributeValue === undefined) {
      el.removeAttribute(name)
      this.#clearRemovedFieldValue(el, name)
      return
    }

    if (isUnsafeReplayAttribute(name, mutation.attributeValue)) {
      return
    }
    const value = archivedResources.attributeValue(
      el,
      name,
      mutation.attributeValue
    )
    el.setAttribute(name, value)
    // Form-field state lives on the PROPERTY, not just the attribute — mirror it
    // so a replayed input shows the captured value, including a field cleared
    // back to empty.
    if (name === 'value' && 'value' in el) {
      ;(el as HTMLInputElement).value = value
      this.#fieldStateApplied.add(el)
    }
  }

  /** A pristine field's text IS its `value` attribute, so removing the attribute
   *  empties the field — but the property stops tracking it once assigned, and
   *  the snapshot render assigns it. Mirroring the clear restores that coupling,
   *  EXCEPT where a field-state record already set the property: the captured
   *  field was dirty then, and a dirty field keeps its text when the attribute
   *  goes. Only the collector's per-edit records carry that text, so clearing
   *  there would lose what the user actually typed. */
  #clearRemovedFieldValue(el: HTMLElement, name: string) {
    if (name !== 'value' || !('value' in el)) {
      return
    }
    if (this.#fieldStateApplied.has(el)) {
      return
    }
    ;(el as HTMLInputElement).value = ''
  }

  /** Presence IS the state of a boolean attribute, so the captured state is
   *  toggled rather than written — the markup a re-serialization reads then says
   *  what the replayed page shows. `checked` is mirrored onto the property as
   *  well because checkedness stops tracking the attribute once anything sets it
   *  (the captured page's fields arrive as preact property writes); every other
   *  boolean attribute reflects its property, so the toggle moves both. */
  #applyBooleanAttribute(el: HTMLElement, name: string, on: boolean) {
    el.toggleAttribute(name, on)
    if (name === 'checked' && 'checked' in el) {
      ;(el as HTMLInputElement).checked = on
    }
  }

  #handleChildListMutation(mutation: TraceMutation) {
    if (mutation.addedNodes.length === 1 && !mutation.target) {
      // Prefer the URL embedded in the mutation itself (set by the injected script
      // at capture time), then fall back to the already-resolved active URL, and
      // finally to the context metadata URL.  This avoids a race where metadata
      // arrives after the first childList mutation fires #renderNewDocument.
      const baseUrl =
        mutation.url || this.#activeUrl || this.metadata?.url || 'unknown'
      this.#renderNewDocument(
        mutation.addedNodes[0] as SimplifiedVNode,
        baseUrl
      )
      return this.#renderVdom()
    }

    const el = this.#queryElement(mutation.target!)
    if (!el) {
      return
    }

    // Before the insertions: a removed TEXT node is matched positionally (see
    // #removeChildren), so a text node added here would be a candidate for it
    // and `el.textContent = 'new'` would replay as the old text plus the new.
    this.#removeChildren(el, mutation)

    // Insert added nodes at their captured position via a detached holder.
    // render(vnode, el) can't append — Preact treats `el` as its render root and
    // reconciles its children, replacing el's first child instead of inserting
    // (which would wipe a real sibling, e.g. body's flash banner).
    const nextRef = mutation.nextSibling
    const candidate = nextRef ? this.#queryElement(nextRef, el) : undefined
    const before = candidate?.parentNode === el ? candidate : null
    mutation.addedNodes.forEach((node) => {
      if (typeof node === 'string') {
        el.insertBefore(document.createTextNode(node), before)
      } else {
        const holder = el.ownerDocument.createElement('div')
        render(transform(node, archivedResources.rewriterForNode(el)), holder)
        while (holder.firstChild) {
          el.insertBefore(holder.firstChild, before)
        }
      }
    })
  }

  /** Drop what a childList mutation removed. An element is found by its ref; a
   *  removed TEXT node has none — `getRef` yields null for it — so each null
   *  entry drops one text child, in the order the collector reported them. */
  #removeChildren(el: HTMLElement, mutation: TraceMutation) {
    const texts = textChildren(el)
    let next = 0
    mutation.removedNodes.forEach((ref) => {
      if (!ref) {
        texts[next++]?.remove()
        return
      }
      this.#queryElement(ref, el)?.remove()
    })
  }

  #queryElement(ref: string, el?: HTMLElement) {
    const rootElement = el || this.iframe?.contentDocument
    if (!rootElement) {
      return
    }
    return rootElement.querySelector(`*[data-wdio-ref="${ref}"]`) as HTMLElement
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
    el.scrollIntoView({ block: 'center', inline: 'center' })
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
    const el = mutation.target ? this.#queryElement(mutation.target) : undefined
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
    if (!this.#overlayOn) {
      clearElementOverlay(this.iframe)
      return
    }
    drawElementOverlay(this.iframe, this.#testSelectors(), {
      onPick: (selector, label) => this.#pickElement(selector, label),
      onHover: (selector, label) => this.#revealA11yRow(selector, label),
      onLeave: () => this.#revealA11yRow()
    })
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
    this.#overlayOn = !this.#overlayOn
    this.#redrawOverlay()
    this.requestUpdate()
  }

  #copyLocator(selector: string) {
    navigator.clipboard?.writeText(selector).catch(() => {})
  }

  async #renderBrowserState(mutationEntry?: TraceMutation) {
    const mutations = this.mutations
    if (!mutations || !mutations.length) {
      return
    }

    const mutationIndex = mutationEntry ? mutations.indexOf(mutationEntry) : 0
    this.#vdom = document.createDocumentFragment()
    const rootIndex =
      mutations
        .map(
          (m, i) =>
            [
              // is document loaded
              m.addedNodes.length === 1 && Boolean(m.url),
              // index
              i
            ] as const
        )
        .filter(
          ([isDocLoaded, docLoadedIndex]) =>
            isDocLoaded && docLoadedIndex <= mutationIndex
        )
        .map(([, i]) => i)
        .pop() || 0

    this.#activeUrl =
      mutations[rootIndex].url || this.metadata?.url || 'unknown'
    for (let i = rootIndex; i <= mutationIndex; i++) {
      await this.#handleMutation(mutations[i]).catch((err) =>
        console.warn(`Failed to render mutation: ${err.message}`)
      )
    }

    /**
     * scroll changed element into view
     */
    const mutation = mutations[mutationIndex]
    if (mutation.target) {
      const el = this.#queryElement(mutation.target)
      if (el) {
        el.scrollIntoView({ block: 'center', inline: 'center' })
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
    if (command.screenshot) {
      return command.screenshot
    }
    const cmds = this.commands ?? []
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
    if (!this.commands?.length) {
      return null
    }
    for (let i = this.commands.length - 1; i >= 0; i--) {
      if (this.commands[i].screenshot) {
        return this.commands[i].screenshot!
      }
    }
    return null
  }

  /** Compact "element overlay" toggle in the browser chrome. Shown only when
   *  the DOM is replayable; boxes the elements the test interacted with. */
  #renderOverlayToggle(hasMutations: number | null) {
    if (!hasMutations) {
      return nothing
    }
    const on = this.#overlayOn
    return html`<button
      title="Element overlay — outline what the test interacted with"
      @click=${() => this.#toggleOverlay()}
      style="display:inline-grid;place-items:center;width:24px;height:24px;margin:0 8px;flex:none;border-radius:6px;cursor:pointer;border:1px solid var(--vscode-panel-border, #2a2a31);background:${
        on ? 'var(--accent, #ff6a3d)' : 'transparent'
      };color:${
        on ? '#1a0d06' : 'var(--vscode-descriptionForeground, #8b8b96)'
      };"
    >
      <icon-mdi-cursor-default-click-outline
        style="width:14px;height:14px;"
      ></icon-mdi-cursor-default-click-outline>
    </button>`
  }

  #renderViewToggle() {
    if (this.#videos.length === 0) {
      return nothing
    }
    return html`
      <div class="view-toggle">
        <button
          class=${this.#viewMode === 'snapshot' ? 'active' : ''}
          @click=${() => this.#setViewMode('snapshot')}
        >
          Snapshot
        </button>
        <button
          class=${this.#viewMode === 'video' ? 'active' : ''}
          @click=${() => this.#setViewMode('video')}
        >
          Screencast
        </button>
        ${
          this.#videos.length > 1
            ? html`<select
                class="compact-select video-select"
                ?disabled=${this.#viewMode !== 'video'}
                @change=${(e: Event) => {
                  this.#setActiveVideo(
                    Number((e.target as HTMLSelectElement).value)
                  )
                  this.#setViewMode('video')
                }}
              >
                ${this.#videos.map(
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

  #renderViewport(hasMutations: number | null) {
    if (this.#viewMode === 'video' && this.#activeVideoUrl) {
      const rec = this.#activeRecording
      return html`<div class="iframe-wrapper">
        <wdio-devtools-screencast-player
          src=${this.#activeVideoUrl}
          .startTime=${rec.startTime}
          .duration=${rec.duration}
        ></wdio-devtools-screencast-player>
      </div>`
    }
    // DOM replay is the primary snapshot whenever the trace carries mutations:
    // #renderBrowserState reconstructs the iframe DOM at the selected command's
    // time, so points without a captured frame (assertions, static waits) still
    // show the real page instead of a blank/stale screenshot.
    if (hasMutations) {
      return html`<div class="iframe-wrapper iframe-wrapper--replay">
        <div class="iframe-sizer">
          <iframe class="origin-top-left" sandbox="allow-same-origin"></iframe>
        </div>
      </div>`
    }
    // No mutation stream (DOM-less / foreign trace): fall back to the selected
    // command's screenshot, a player trace's frame for it, then the latest
    // available frame.
    const screenshot = this.#screenshotData ?? this.#latestAutoScreenshot
    const src = screenshot
      ? `data:${imageMime(screenshot)};base64,${screenshot}`
      : this.#playerFrames.current
    if (src) {
      return html`<div class="iframe-wrapper">
        <div
          class="screenshot-overlay"
          style="position:relative;flex:1;min-height:0;"
        >
          <img src="${src}" />
        </div>
      </div>`
    }
    return html`<wdio-devtools-placeholder
      style="height: 100%"
    ></wdio-devtools-placeholder>`
  }

  render() {
    // A list seen whole starts at its first capture; a live run's follows its newest one (`#followLatest`).
    if (
      !this.#liveFollow.following &&
      this.mutations &&
      this.mutations.length &&
      !this.#activeUrl
    ) {
      this.#setIframeSize()
      this.#renderBrowserState()
    }
    const hasMutations = this.mutations && this.mutations.length
    return html`
      <section
        class="w-full h-full bg-sideBarBackground rounded-[14px] border-2 border-panelBorder"
      >
        ${
          this.#deviceCapture
            ? renderDeviceChrome(
                this.#deviceCapture.device,
                this.#renderViewToggle()
              )
            : renderBrowserChrome(
                this.#displayUrl,
                html`${this.#renderOverlayToggle(
                  hasMutations
                )}${this.#renderViewToggle()}`
              )
        }
        ${this.#renderViewport(hasMutations)}
      </section>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [COMPONENT]: DevtoolsBrowser
  }
}
