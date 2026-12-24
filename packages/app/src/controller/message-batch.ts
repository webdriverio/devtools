const FRAME_MS = 16

/**
 * Hands a live run's messages over once a frame, so a burst costs the page one
 * render instead of one per message. The first after a quiet spell goes
 * straight through, and a hidden page takes each as it comes: its timers are
 * throttled, and rerun on save runs while the dashboard sits behind an editor.
 */
export class MessageBatch<T> {
  readonly #handle: (message: T) => void
  #waiting: T[] = []
  #timer?: ReturnType<typeof setTimeout>

  constructor(handle: (message: T) => void) {
    this.#handle = handle
  }

  push(message: T): void {
    this.#waiting.push(message)
    if (this.#timer === undefined || document.hidden) {
      this.#flush()
    }
  }

  /** Drops what waits: the socket it came from is gone. */
  clear(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#waiting = []
  }

  #flush = () => {
    clearTimeout(this.#timer)
    this.#timer = undefined
    if (!this.#waiting.length) {
      return
    }
    const messages = this.#waiting
    this.#waiting = []
    this.#timer = setTimeout(this.#flush, FRAME_MS)
    messages.forEach((message) => this.#handle(message))
  }
}
