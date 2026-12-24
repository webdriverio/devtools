import type { ReactiveController, ReactiveControllerHost } from 'lit'

import {
  isSwitchedOff,
  KBD,
  onKeyboardFocus
} from '../../controller/keyboard.js'

export interface StudioKeys {
  step: (dir: -1 | 1) => void
  test: (dir: -1 | 1) => void
  jump: (to: 'start' | 'end') => void
  play: () => void
  speed: (delta: -1 | 1) => void
  /** Closes what is on top; false when nothing was. */
  close: () => boolean
  failure: () => void
  panels: () => void
  tests: () => void
  /** Lists the tests to find one by name. */
  filter: () => void
}

const TYPING = 'input, textarea, select, [contenteditable]'
/** What moves with the arrow keys and is pressed with Space by itself, and what scrolls. */
const OWN_KEYS =
  'a, summary, [role="tab"], [role="treeitem"], [data-row], .cm-content, [tabindex="0"]:not(button, [role="slider"])'
const MOVES_OR_PRESSES = ['ArrowUp', 'ArrowDown', ' ']

/** The dashboard's own keys, beside the ones the player shares. */
export class StudioKeyboard implements ReactiveController {
  readonly #keys: StudioKeys
  readonly #isPlayer: () => boolean
  readonly #shared: [string, (event: Event) => void][]

  constructor(
    host: ReactiveControllerHost,
    isPlayer: () => boolean,
    keys: StudioKeys
  ) {
    this.#keys = keys
    this.#isPlayer = isPlayer
    const detail = <T>(event: Event) => (event as CustomEvent<T>).detail
    this.#shared = [
      [KBD.togglePlay, () => keys.play()],
      [KBD.step, (event) => keys.step(detail<{ dir: -1 | 1 }>(event).dir)],
      [
        KBD.jump,
        (event) => keys.jump(detail<{ to: 'start' | 'end' }>(event).to)
      ],
      [
        KBD.speed,
        (event) => keys.speed(detail<{ delta: -1 | 1 }>(event).delta)
      ],
      [KBD.focusFilter, () => keys.filter()]
    ]
    host.addController(this)
  }

  hostConnected(): void {
    this.#shared.forEach(([name, on]) => window.addEventListener(name, on))
    window.addEventListener('keydown', this.#onKey)
  }

  hostDisconnected(): void {
    this.#shared.forEach(([name, on]) => window.removeEventListener(name, on))
    window.removeEventListener('keydown', this.#onKey)
  }

  #actionOf(event: KeyboardEvent): (() => unknown) | undefined {
    const keys = this.#keys
    switch (event.key) {
      case 'ArrowUp':
        return () => keys.test(-1)
      case 'ArrowDown':
        return () => keys.test(1)
      case 'f':
        return keys.failure
      case 'p':
        return keys.panels
      case 't':
        return keys.tests
      default:
        return this.#isPlayer() ? undefined : this.#playbackOf(event.key)
    }
  }

  /** The playback keys, which every view shares in the player only. */
  #playbackOf(key: string): (() => unknown) | undefined {
    const keys = this.#keys
    return {
      ' ': keys.play,
      ',': () => keys.speed(-1),
      '.': () => keys.speed(1)
    }[key]
  }

  #onKey = (event: KeyboardEvent): void => {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return
    }
    const [target] = event.composedPath()
    const element = target instanceof HTMLElement ? target : undefined
    const dialog = event
      .composedPath()
      .some((node) => node instanceof HTMLDialogElement)
    if (dialog) {
      return
    }
    if (event.key === 'Escape') {
      if (this.#keys.close()) {
        event.preventDefault()
      }
      return
    }
    if (element?.matches(TYPING) || isSwitchedOff(event)) {
      return
    }
    if (
      (MOVES_OR_PRESSES.includes(event.key) && element?.matches(OWN_KEYS)) ||
      (event.key === ' ' && onKeyboardFocus(event))
    ) {
      return
    }
    const action = this.#actionOf(event)
    if (action) {
      event.preventDefault()
      action()
    }
  }
}
