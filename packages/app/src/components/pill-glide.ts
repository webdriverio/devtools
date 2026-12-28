import type { ReactiveController, ReactiveControllerHost } from 'lit'

type GlideHost = ReactiveControllerHost & HTMLElement

const sameItems = (a: unknown[], b: unknown[]) =>
  a.length === b.length && a.every((item, i) => item === b[i])

/**
 * Tells a strip of buttons where its pressed one is (`--pill-x`, `--pill-w`, and `-y`, `-h` for one that stands), so
 * one pill drawn by its styles can slide there, and scrolls a strip too narrow for
 * all of them to the one just pressed. `data-pill` comes a frame after
 * the first place, so the pill appears where it belongs instead of flying in.
 */
export class PillGlide implements ReactiveController {
  #host: GlideHost
  #strip: string
  #pressed: string
  #watched?: Element
  #buttons: Element[] = []
  /** The pressed button at the last update, and the one the strip last scrolled to. */
  #asked: Element | null = null
  #shown?: Element
  // Told of a size once the page is laid out, so a count that grows in a button costs no layout of its own.
  // A strip in a tab that is not open has no width until it is.
  #resized = new ResizeObserver((sizes) => {
    if (sizes.some(({ target }) => target === this.#watched)) {
      this.#shown = undefined
    }
    this.#place()
  })

  constructor(host: GlideHost, strip: string, pressed: string) {
    this.#host = host
    this.#strip = strip
    this.#pressed = pressed
    host.addController(this)
  }

  hostDisconnected(): void {
    this.#resized.disconnect()
    this.#watched = undefined
    this.#buttons = []
    this.#asked = null
  }

  hostUpdated(): void {
    const strip = this.#host.shadowRoot?.querySelector(this.#strip)
    if (!strip) {
      return
    }
    const buttons = [...strip.children]
    if (strip !== this.#watched || !sameItems(buttons, this.#buttons)) {
      this.#resized.disconnect()
      ;[strip, ...buttons].forEach((el) => this.#resized.observe(el))
      this.#watched = strip
      this.#buttons = buttons
    }
    const pressed = strip.querySelector(this.#pressed)
    if (pressed !== this.#asked) {
      this.#asked = pressed
      this.#place()
    }
  }

  #place(): void {
    const strip = this.#watched as HTMLElement | undefined
    const pressed = strip?.querySelector<HTMLElement>(this.#pressed)
    if (!strip || !pressed?.offsetWidth) {
      return
    }
    strip.style.setProperty('--pill-x', `${pressed.offsetLeft}px`)
    strip.style.setProperty('--pill-w', `${pressed.offsetWidth}px`)
    strip.style.setProperty('--pill-y', `${pressed.offsetTop}px`)
    strip.style.setProperty('--pill-h', `${pressed.offsetHeight}px`)
    if (pressed !== this.#shown) {
      this.#shown = pressed
      const before = pressed.offsetLeft
      const past = before + pressed.offsetWidth - strip.clientWidth
      strip.scrollLeft = Math.max(past, Math.min(before, strip.scrollLeft))
      const above = pressed.offsetTop
      const below = above + pressed.offsetHeight - strip.clientHeight
      strip.scrollTop = Math.max(below, Math.min(above, strip.scrollTop))
    }
    if (!strip.hasAttribute('data-pill')) {
      requestAnimationFrame(() => strip.setAttribute('data-pill', ''))
    }
  }
}
