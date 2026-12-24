import { WebSocket } from 'ws'

export interface WorkerConnectionHandlers {
  /** Every socket attempted, so a subclass can hook it (Selenium unrefs it on upgrade). */
  created(ws: WebSocket): void
  open(): void
  message(raw: Buffer | string): void
  /** An open socket failing, or the last attempt failing to connect. */
  error(err: unknown): void
  /** An open socket closing, or the last attempt failing to connect. */
  closed(): void
}

export interface WorkerConnectionOptions {
  /** Attempts after the first one, made only while the socket has never opened. */
  retries: number
  retryMs: number
}

/**
 * The worker's socket to the backend. An attempt that fails before the socket
 * ever opened (refused, reset, a failed handshake) is retried, so a backend
 * that is still binding, or a passing failure, does not cost the run its whole
 * capture.
 */
export class WorkerConnection {
  readonly settled: Promise<boolean>
  #settle!: (opened: boolean) => void
  #url: string
  #on: WorkerConnectionHandlers
  #retriesLeft: number
  #retryMs: number
  #timer: NodeJS.Timeout | undefined
  #cancelled = false

  constructor(
    url: string,
    on: WorkerConnectionHandlers,
    options: WorkerConnectionOptions
  ) {
    this.#url = url
    this.#on = on
    this.#retriesLeft = options.retries
    this.#retryMs = options.retryMs
    this.settled = new Promise((resolve) => (this.#settle = resolve))
    this.#attempt()
  }

  /** True between a failed attempt and the next one. */
  get retrying(): boolean {
    return this.#timer !== undefined
  }

  /** No further attempt; a socket already open is left to its owner to close. */
  cancel(): void {
    this.#cancelled = true
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#settle(false)
  }

  #attempt(): void {
    const ws = new WebSocket(this.#url)
    let opened = false
    this.#on.created(ws)
    ws.on('open', () => {
      opened = true
      this.#settle(true)
      this.#on.open()
    })
    ws.on('message', (raw: Buffer | string) => this.#on.message(raw))
    ws.on('error', (err: unknown) => {
      if (!opened && this.#retriesLeft > 0 && !this.#cancelled) {
        this.#retriesLeft--
        this.#timer = setTimeout(() => {
          this.#timer = undefined
          this.#attempt()
        }, this.#retryMs)
        this.#timer.unref()
        return
      }
      if (!opened) {
        this.#settle(false)
      }
      this.#on.error(err)
    })
    ws.on('close', () => {
      // A failed attempt with another one coming is not the end of the socket.
      if (this.#timer) {
        return
      }
      this.#on.closed()
    })
  }
}
