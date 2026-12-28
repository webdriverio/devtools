import { html } from 'lit'
import { styleMap } from 'lit/directives/style-map.js'
import type { ReactiveController, ReactiveControllerHost } from 'lit'
// @ts-expect-error see https://github.com/GoogleChromeLabs/pointer-tracker/pull/17
import type { Pointer, InputEvent } from 'pointer-tracker'
// @ts-expect-error see https://github.com/GoogleChromeLabs/pointer-tracker/pull/17
import PointerTracker from 'pointer-tracker'

import { onKeyboardFocus } from '../controller/keyboard.js'

/** How far one arrow key press moves a divider. */
const KEY_STEP_PX = 24

export enum Direction {
  horizontal = 'horizontal',
  vertical = 'vertical'
}

type DragControllerHost = HTMLElement & ReactiveControllerHost
type AsyncGetElFn = () => Element | Promise<Element | null>

/** Bounds accept getters so panes with a layout-dependent budget clamp live. */
type Bound = number | (() => number)

interface DragControllerOptions {
  /** Accepts a getter, like the bounds: a window-derived default resolved once
   *  at construction never follows the window it was derived from. */
  initialPosition: Bound
  /**
   * Which edge the pane is measured from. `start` (the default) is a pane on
   * the left or top, whose size grows as the handle moves away from that edge.
   * `end` is a pane on the right or bottom: its handle sits on its inner edge,
   * so the position is an offset from the far side and dragging TOWARDS the
   * start makes it bigger.
   */
  anchor?: 'start' | 'end'
  direction: Direction
  /** Where the user's size is kept; a getter gives each arrangement of the page a size of its own. */
  localStorageKey?: string | (() => string)
  minPosition?: Bound
  maxPosition?: Bound
  getContainerEl: AsyncGetElFn
}

function resolveBound(bound: Bound | undefined): number | undefined {
  return typeof bound === 'function' ? bound() : bound
}

type State = 'dragging' | 'idle'

const defaultOptions = {
  getContainerEl: () => Promise.resolve(null)
}

export class DragController implements ReactiveController {
  #id = Math.random().toString(36).slice(2, 9)
  #host: DragControllerHost
  #options: DragControllerOptions
  #x = 0
  #y = 0

  #cursorPositionX = 0
  #cursorPositionY = 0

  #containerEl: HTMLElement = null!
  #draggableEl: HTMLElement = null!

  #state: State = 'idle'
  #pointerTracker: PointerTracker | null = null
  /** Whether the current position is the user's own — restored from storage or
   *  dragged — rather than derived from the window. */
  #userChosen = false
  /** The key the user's size was last read under. */
  #readKey?: string
  /** What the user chose, which a window that has room for it again gives back. */
  #chosen = 0

  constructor(host: DragControllerHost, options: DragControllerOptions) {
    this.#host = host
    this.#host.addController(this)
    this.#options = Object.assign({}, defaultOptions, options)

    Promise.all([this.#getDraggableEl(), options.getContainerEl()]).then(
      ([draggableEl, containerEl]) => {
        if (!draggableEl || !containerEl) {
          // Retry after a short delay. Quietly: a host renders only the sliders
          // its current mode needs, so a handle whose pane is absent is expected
          // — hostUpdated → #maybeReinit picks it up if it ever appears.
          setTimeout(async () => {
            const [retryDraggableEl, retryContainerEl] = await Promise.all([
              this.#getDraggableEl(),
              options.getContainerEl()
            ])
            if (retryDraggableEl && retryContainerEl) {
              this.#containerEl = retryContainerEl as HTMLElement
              // Set up by #maybeReinit meanwhile: again would drop a drag under way.
              if (retryDraggableEl !== this.#draggableEl) {
                this.#draggableEl = retryDraggableEl as HTMLElement
                this.#init()
              }
            }
          }, 50)
          return
        }

        // TODO Add typeguard to check if HTMLElement
        this.#draggableEl = draggableEl as HTMLElement
        this.#containerEl = containerEl as HTMLElement
        this.#init()
      }
    )

    this.#readStored()
  }

  get #storageKey(): string | undefined {
    const key = this.#options.localStorageKey
    return typeof key === 'function' ? key() : key
  }

  // A stored size is the user's own choice and keeps winning; only a derived
  // default follows the window.
  #readStored() {
    this.#readKey = this.#storageKey
    const stored = parseInt(
      (this.#readKey && localStorage.getItem(this.#readKey)) || '',
      10
    )
    this.#userChosen = Number.isFinite(stored)
    this.#chosen = this.#userChosen
      ? stored
      : (resolveBound(this.#options.initialPosition) ?? 0)
    this.#setPosition(this.#chosen, this.#chosen)
  }

  /**
   * Own listener, not `window.onresize`: that is a single slot, so with five
   * controllers on the page only the last one constructed ever ran — which is
   * why nothing re-fitted on resize.
   *
   * Registered per CONNECT, not once in the constructor: Lit detaches and
   * reattaches a host without rebuilding its controllers, and a listener
   * removed on disconnect and never restored leaves that pane deaf to resizes
   * for the rest of the page's life. `addEventListener` with the same
   * reference is idempotent, so reconnecting twice cannot double-subscribe.
   */
  hostConnected(): void {
    window.addEventListener('resize', this.#onWindowResize)
  }

  /** Follow the window — the same re-resolution a changed input triggers. */
  #onWindowResize = () => {
    this.refreshBounds()
    this.#host.requestUpdate()
    void this.#adjustPosition()
  }

  async #getDraggableEl() {
    await this.#host.updateComplete
    return this.#host.shadowRoot!.querySelector(
      `button[data-draggable-id="${this.#id}"]`
    )
  }

  #setPosition(x: number, y: number) {
    const min = resolveBound(this.#options.minPosition) ?? 0
    const max = resolveBound(this.#options.maxPosition)
    if (this.#options.direction === Direction.horizontal) {
      let nx = Math.max(x, min)
      if (max !== undefined) {
        nx = Math.min(nx, max)
      }
      this.#x = nx
    } else {
      let ny = Math.max(y, min)
      if (max !== undefined) {
        ny = Math.min(ny, max)
      }
      this.#y = ny
    }
  }

  #getPosition() {
    return this.#options.direction === Direction.horizontal ? this.#x : this.#y
  }

  /** The pane's size in pixels. */
  get size(): number {
    return this.#getPosition()
  }

  getPosition() {
    return `flex-basis: ${this.#getPosition()}px`
  }

  #init() {
    // stop previous tracker if element was re-created
    if (this.#pointerTracker) {
      this.#pointerTracker.stop()
      this.#pointerTracker = null
    }

    const onDrag = this.#onDrag
    const onDragStart = this.#onDragStart
    const onDragEnd = this.#onDragEnd
    const adjustPosition = this.#adjustPosition.bind(this)
    const updateState = (state: State) => (this.#state = state)
    const host = this.#host

    this.#pointerTracker = new PointerTracker(this.#draggableEl, {
      start(pointer: Pointer) {
        onDragStart(pointer)
        updateState('dragging')
        host.requestUpdate()
        return true
      },
      move(previousPointers: Pointer[], changedPointers: Pointer[]) {
        onDrag(previousPointers, changedPointers)
      },
      end(pointer: Pointer, ev: Event) {
        onDragEnd(pointer, ev as InputEvent)
        updateState('idle')
        host.requestUpdate()
        adjustPosition()
      }
    })

    this.#adjustPosition()
  }

  /**
   * Re-resolve this pane against its inputs as they are NOW, and report whether
   * it moved.
   *
   * A derived default is recomputed outright: its inputs are not all present
   * when a controller is constructed — a workbench builds its controllers
   * during field initialization, before the consumed metadata context has
   * delivered anything — so a default derived from a capture's shape starts
   * from a fallback.
   *
   * A position the USER chose is re-clamped rather than left alone, because the
   * bounds are derived too. A width chosen for one capture's shape can exceed
   * what the next one allows, and without this it kept an obsolete oversized
   * column, taking room from its neighbour until something resized the window.
   *
   * Call this when an INPUT changes, never on every render: the derivation must
   * not be fed a box that is still settling, which is how an earlier attempt at
   * this produced a 40px column.
   */
  refreshBounds(): boolean {
    const before = this.#getPosition()
    if (this.#storageKey !== this.#readKey) {
      this.#readStored()
    } else if (this.#userChosen) {
      this.#setPosition(this.#chosen, this.#chosen)
    } else {
      const derived = resolveBound(this.#options.initialPosition) ?? 0
      this.#setPosition(derived, derived)
    }
    return this.#getPosition() !== before
  }

  hostUpdated() {
    this.#maybeReinit()
  }

  hostDisconnected(): void {
    if (this.#pointerTracker) {
      this.#pointerTracker.stop()
    }
    window.removeEventListener('resize', this.#onWindowResize)
  }

  #handleWindowMove(pointer: Pointer) {
    if (!this.#draggableEl || !this.#containerEl) {
      return
    }

    // JavaScript’s floats can be weird, so we’re flooring these to integers.
    const cursorPositionX = Math.floor(pointer.pageX)
    const cursorPositionY = Math.floor(pointer.pageY)

    const hasCursorMoved =
      cursorPositionX !== this.#cursorPositionX ||
      cursorPositionY !== this.#cursorPositionY

    if (hasCursorMoved) {
      // The difference between the cursor’s previous position and its current position.
      const xDelta = cursorPositionX - this.#cursorPositionX
      const yDelta = cursorPositionY - this.#cursorPositionY

      this.#cursorPositionX = cursorPositionX
      this.#cursorPositionY = cursorPositionY
      this.#moveBy(xDelta, yDelta)
    }
  }

  #moveBy(xDelta: number, yDelta: number) {
    const sign = this.#options.anchor === 'end' ? -1 : 1
    this.#setPosition(this.#x + sign * xDelta, this.#y + sign * yDelta)
    // From here on this pane's height is the user's, not the window's.
    this.#userChosen = true
    this.#chosen = this.#getPosition()

    const key = this.#storageKey
    if (key) {
      localStorage.setItem(key, JSON.stringify(this.#getPosition()))
    }
    this.#host.requestUpdate()
  }

  #onKey = (event: KeyboardEvent) => {
    const [back, forward] =
      this.#options.direction === Direction.horizontal
        ? ['ArrowLeft', 'ArrowRight']
        : ['ArrowUp', 'ArrowDown']
    if (
      (event.key !== back && event.key !== forward) ||
      !onKeyboardFocus(event)
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const step = event.key === back ? -KEY_STEP_PX : KEY_STEP_PX
    this.#moveBy(step, step)
    void this.#adjustPosition()
  }

  /** Or the browser may drag a picture under the handle instead, which ends the resize halfway. */
  #keepDrag = (event: MouseEvent) => event.preventDefault()

  #onDragStart = (pointer: Pointer) => {
    this.#cursorPositionX = Math.floor(pointer.pageX)
    this.#cursorPositionY = Math.floor(pointer.pageY)

    return true
  }

  #onDrag = (_previousPointers: Pointer[], pointers: Pointer[]) => {
    const [pointer] = pointers
    window.dispatchEvent(
      new CustomEvent('window-drag', {
        bubbles: true,
        composed: true,
        detail: {
          pointer,
          containerEl: this.#containerEl,
          draggableEl: this.#draggableEl
        }
      })
    )
    this.#handleWindowMove(pointer)
  }

  #onDragEnd = (_pointer: Pointer, ev: InputEvent) => {
    const el = ev.target! as HTMLDivElement
    el.removeAttribute('data-state')
  }

  async #maybeReinit() {
    const draggableEl = await this.#getDraggableEl()
    if (!draggableEl) {
      return
    }
    // if slider was removed (collapsed) and re-added, re-init pointer tracker
    if (this.#draggableEl !== draggableEl) {
      this.#draggableEl = draggableEl as HTMLElement
      // The container often doesn't exist at construction (the sidebar renders
      // only after a connection), so it must be resolved here too — otherwise
      // the tracker attaches but #handleWindowMove bails on a null container
      // and the drag silently no-ops.
      if (!this.#containerEl) {
        const containerEl = await this.#options.getContainerEl()
        if (containerEl) {
          this.#containerEl = containerEl as HTMLElement
        }
      }
      this.#init()
    }
  }

  getSlider(className = '', name = 'Resize panes') {
    const fromEnd = this.#options.anchor === 'end'
    const anchor =
      this.#options.direction === Direction.horizontal
        ? fromEnd
          ? 'right'
          : 'left'
        : this.#options.direction === Direction.vertical
          ? fromEnd
            ? 'bottom'
            : 'top'
          : ''
    // The edge class must match the anchor. It used to be `left-0`/`top-0`
    // unconditionally, which an inline `left`/`top` simply overrides — but an
    // END-anchored handle sets the OPPOSITE property, so `left:0` from the
    // class and `right:Npx` inline both applied and, on a fixed-width absolute
    // box, `left` wins: the handle pinned itself to the container's start edge
    // instead of sitting on its own pane.
    className +=
      this.#options.direction === Direction.horizontal
        ? ` cursor-col-resize ${fromEnd ? 'right-0' : 'left-0'} h-full w-[10px]`
        : this.#options.direction === Direction.vertical
          ? ` cursor-row-resize ${fromEnd ? 'bottom-0' : 'top-0'} w-full h-[10px]`
          : ''

    return html`
      <button
        data-draggable-id=${this.#id}
        data-dragging=${this.#state}
        style=${styleMap({ [anchor]: `${this.#getPosition() - 5}px` })}
        class="absolute ${className}"
        role="separator"
        aria-label=${name}
        aria-orientation=${
          this.#options.direction === Direction.horizontal
            ? 'vertical'
            : 'horizontal'
        }
        aria-valuemin="0"
        aria-valuemax=${
          this.#options.direction === Direction.horizontal
            ? window.innerWidth
            : window.innerHeight
        }
        aria-valuenow=${Math.round(this.#getPosition())}
        @keydown=${this.#onKey}
        @mousedown=${this.#keepDrag}
      ></button>
    `
  }

  async #adjustPosition() {
    const draggableEl = await this.#getDraggableEl()
    // A handle that is not shown says its pane is sized by the styles for now.
    if (!draggableEl || (draggableEl as HTMLElement).offsetParent === null) {
      return
    }

    // allow matching when additional inline styles are present
    const slidingElem = (
      draggableEl.parentElement || this.#host.shadowRoot
    )?.querySelector(`*[style*="flex-basis: ${this.#getPosition()}px"]`)
    if (!slidingElem) {
      return
    }
    const rect = (slidingElem as HTMLElement).getBoundingClientRect()
    const direction =
      this.#options.direction === Direction.horizontal ? 'width' : 'height'
    const compareVal = rect[direction]
    if (this.#getPosition() !== compareVal) {
      this.#setPosition(rect.width, rect.height)
      this.#host.requestUpdate()
    }
  }
}
