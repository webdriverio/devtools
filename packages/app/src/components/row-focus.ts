import type { ReactiveController, ReactiveControllerHost } from 'lit'

import { onKeyboardFocus } from '../controller/keyboard.js'

/** Marks the button that stands for its row in the tab order; rendered with `tabindex="-1"`. */
const ROW = '[data-row]'

/** Every row under `el` as it reads on screen, through the shadow roots and slots between. */
function rowsUnder(el: Element, into: HTMLElement[] = []): HTMLElement[] {
  const below =
    el instanceof HTMLSlotElement
      ? el.assignedElements()
      : (el.shadowRoot ?? el).children
  for (const child of below) {
    if (child instanceof HTMLElement && child.matches(ROW)) {
      if (child.checkVisibility()) {
        into.push(child)
      }
    } else {
      rowsUnder(child, into)
    }
  }
  return into
}

/**
 * Makes a list of rows one stop in the tab order, however its rows are nested:
 * Tab lands on the row last visited, up and down move between rows, right and
 * left open and close one.
 */
export class RowFocus implements ReactiveController {
  #host: ReactiveControllerHost & HTMLElement
  #list: () => string | undefined
  #watched?: HTMLElement
  #current?: HTMLElement

  constructor(
    host: ReactiveControllerHost & HTMLElement,
    list: () => string | undefined
  ) {
    this.#host = host
    this.#list = list
    host.addController(this)
  }

  hostUpdated(): void {
    const selector = this.#list()
    const list = selector
      ? this.#host.shadowRoot?.querySelector<HTMLElement>(selector)
      : undefined
    if (!list || list === this.#watched) {
      return
    }
    this.#watched = list
    list.tabIndex = 0
    list.addEventListener('focusin', this.#onFocusIn)
    list.addEventListener('focusout', this.#onFocusOut)
    list.addEventListener('keydown', this.#onKeyDown)
  }

  #onFocusIn = (event: FocusEvent): void => {
    const list = this.#watched!
    const [target] = event.composedPath() as HTMLElement[]
    if (target !== list) {
      // Out of the order while a row has the focus, or Shift+Tab would land here and be sent back.
      list.tabIndex = -1
      this.#current = target.matches(ROW) ? target : this.#current
    } else if (list.matches(':focus-visible')) {
      const row = this.#current?.isConnected
        ? this.#current
        : rowsUnder(list)[0]
      row?.focus()
    }
  }

  #onFocusOut = (): void => {
    this.#watched!.tabIndex = 0
  }

  #onKeyDown = (event: KeyboardEvent): void => {
    const [target] = event.composedPath() as HTMLElement[]
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (step) {
      event.preventDefault()
      const rows = rowsUnder(this.#watched!)
      const at = rows.indexOf(
        target.matches(ROW) ? target : (this.#current ?? target)
      )
      rows[Math.min(rows.length - 1, Math.max(0, at + step))]?.focus()
      return
    }
    // Left and right step through the actions everywhere else, and after a click on a row.
    const open = { ArrowRight: 'true', ArrowLeft: 'false' }[event.key]
    if (!open || !target.matches(ROW) || !onKeyboardFocus(event)) {
      return
    }
    const toggle = (
      target.getRootNode() as ShadowRoot
    ).querySelector<HTMLElement>('[aria-expanded]:not(.hidden)')
    if (toggle && toggle.getAttribute('aria-expanded') !== open) {
      event.preventDefault()
      toggle.click()
    }
  }
}
