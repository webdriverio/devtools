/** When a backend nobody else stops (one started detached) is free to go. */
export interface IdleExitOptions {
  /** How long the backend must stay idle first; covers a dashboard reload. */
  afterMs: number
  onIdle: () => void
}

interface ClosableSocket {
  once(event: 'close', listener: () => void): unknown
}

/**
 * Idle means a dashboard has connected at least once, and now neither a
 * dashboard nor a test process is connected. Before the first dashboard the
 * backend keeps serving: the user may still open the URL by hand.
 */
export class IdleExit {
  #options: IdleExitOptions | undefined
  #dashboardSeen = false
  #connected = new Set<ClosableSocket>()
  #timer: NodeJS.Timeout | undefined

  constructor(options?: IdleExitOptions) {
    this.#options = options
  }

  trackDashboard(socket: ClosableSocket): void {
    this.#dashboardSeen = true
    this.#track(socket)
  }

  trackWorker(socket: ClosableSocket): void {
    this.#track(socket)
  }

  #track(socket: ClosableSocket): void {
    this.#connected.add(socket)
    clearTimeout(this.#timer)
    socket.once('close', () => {
      this.#connected.delete(socket)
      this.#check()
    })
  }

  /** For a deliberate stop: the sockets closing next must not schedule an exit. */
  disarm(): void {
    this.#options = undefined
    clearTimeout(this.#timer)
  }

  #check(): void {
    const options = this.#options
    if (!options || !this.#dashboardSeen || this.#connected.size > 0) {
      return
    }
    clearTimeout(this.#timer)
    this.#timer = setTimeout(options.onIdle, options.afterMs)
  }
}
