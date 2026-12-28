import type { ReactiveController, ReactiveControllerHost } from 'lit'

/** Window CustomEvents emitted by the keyboard controller. Player components
 *  (the timeline) and the sidebar filter listen for the ones they handle, so
 *  the same shortcuts work in both the trace player and the live dashboard. */
export const KBD = {
  togglePlay: 'kbd:toggle-play',
  step: 'kbd:step', // detail: { dir: -1 | 1 }
  jump: 'kbd:jump', // detail: { to: 'start' | 'end' }
  speed: 'kbd:speed', // detail: { delta: -1 | 1 }
  focusFilter: 'kbd:focus-filter'
} as const

export interface KeyboardOptions {
  /** Whether the trace player is active — gates the playback keys. */
  isPlayer: () => boolean
  /** Toggle the shortcuts help overlay. */
  toggleHelp: () => void
  /** Open the search over the run, or close it. */
  toggleSearch: () => void
}

function isTyping(event: KeyboardEvent): boolean {
  const el = (event.composedPath()[0] ?? event.target) as HTMLElement | null
  if (!el || !el.tagName) {
    return false
  }
  const tag = el.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable
  )
}

// `:focus-visible` cannot tell: Chrome turns it on for a clicked button too, at the first key pressed.
let focusFromPointer = false
globalThis.addEventListener?.(
  'pointerdown',
  () => (focusFromPointer = true),
  true
)
globalThis.addEventListener?.(
  'keydown',
  (event) => {
    if (event.key === 'Tab') {
      focusFromPointer = false
    }
  },
  true
)

/** Whether the key was pressed on a button reached with the keyboard, which it then belongs to; one just clicked leaves the playback keys alone. */
export function onKeyboardFocus(event: KeyboardEvent): boolean {
  return (
    !focusFromPointer && event.composedPath()[0] instanceof HTMLButtonElement
  )
}

/** What Space does something to by itself; a focused scroll area also moves with Home and End. The timeline, a slider, is what these keys play. */
const SCROLL_AREA = '[tabindex="0"]:not(button, [role="slider"])'
const TAKES_SPACE = `button, summary, ${SCROLL_AREA}`
const TAKES_ENDS = SCROLL_AREA

function belongsToTarget(event: KeyboardEvent): boolean {
  const own =
    event.key === ' '
      ? TAKES_SPACE
      : event.key === 'Home' || event.key === 'End'
        ? TAKES_ENDS
        : undefined
  const [target] = event.composedPath()
  return (
    own !== undefined &&
    !focusFromPointer &&
    target instanceof HTMLElement &&
    target.matches(own)
  )
}

const CHARACTER_KEYS = 'characterKeys'

/** Whether a single letter or sign is a shortcut, which someone who speaks to their computer wants to turn off. */
export const characterKeysOn = (): boolean =>
  localStorage.getItem(CHARACTER_KEYS) !== 'off'

export const switchCharacterKeys = (on: boolean): void =>
  localStorage.setItem(CHARACTER_KEYS, on ? 'on' : 'off')

export const isSwitchedOff = ({ key }: KeyboardEvent): boolean =>
  key.length === 1 && key !== ' ' && !characterKeysOn()

const inDialog = (event: KeyboardEvent): boolean =>
  event.composedPath().some((node) => node instanceof HTMLDialogElement)

const IS_MAC = /mac|iphone|ipad/i.test(navigator.platform)

/** How the search shortcut reads on this machine. */
export const SEARCH_KEY_LABEL = IS_MAC ? '⌘K' : 'Ctrl K'

const isSearchKey = (event: KeyboardEvent): boolean =>
  (IS_MAC ? event.metaKey : event.ctrlKey) &&
  !event.altKey &&
  !event.shiftKey &&
  event.key.toLowerCase() === 'k'

export function emit(name: string, detail?: unknown): void {
  window.dispatchEvent(new CustomEvent(name, { detail }))
}

/** Global keyboard shortcuts, attached at the app root. Maps keys to semantic
 *  window events rather than reaching into components, so player and dashboard
 *  reuse the same wiring. */
export class KeyboardController implements ReactiveController {
  #opts: KeyboardOptions

  constructor(host: ReactiveControllerHost, opts: KeyboardOptions) {
    host.addController(this)
    this.#opts = opts
  }

  hostConnected(): void {
    window.addEventListener('keydown', this.#onKey)
  }

  hostDisconnected(): void {
    window.removeEventListener('keydown', this.#onKey)
  }

  // Navigation keys → step/jump, in BOTH modes. The player steps the timeline;
  // the dashboard walks the command list (both via the same events).
  #navKeys: Record<string, () => void> = {
    ArrowLeft: () => emit(KBD.step, { dir: -1 }),
    ArrowRight: () => emit(KBD.step, { dir: 1 }),
    Home: () => emit(KBD.jump, { to: 'start' }),
    End: () => emit(KBD.jump, { to: 'end' })
  }

  // Playback keys → only meaningful in the player.
  #playerKeys: Record<string, () => void> = {
    ' ': () => emit(KBD.togglePlay),
    ',': () => emit(KBD.speed, { delta: -1 }),
    '.': () => emit(KBD.speed, { delta: 1 })
  }

  #onKey = (event: KeyboardEvent): void => {
    if (isSearchKey(event)) {
      event.preventDefault()
      this.#opts.toggleSearch()
      return
    }
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.defaultPrevented
    ) {
      return
    }
    if (isTyping(event) || isSwitchedOff(event)) {
      return
    }
    if (event.key === '?') {
      event.preventDefault()
      this.#opts.toggleHelp()
      return
    }
    if (inDialog(event) || belongsToTarget(event)) {
      return
    }
    if (event.key === '/') {
      event.preventDefault()
      emit(KBD.focusFilter)
      return
    }
    const handler =
      this.#navKeys[event.key] ??
      (this.#opts.isPlayer() ? this.#playerKeys[event.key] : undefined)
    if (handler) {
      event.preventDefault()
      handler()
    }
  }
}
