type Shot = string | undefined

/** From this long, a command's own time hides the two frames its screenshot takes. */
const WORTH_WAITING_MS = 250

/** A test's next command usually follows sooner, and the browser runs it slower while it takes a screenshot. */
const PAUSE_MS = 20

/** Commands that load a page, by the names of every adapter. */
const LOADS_PAGE: ReadonlySet<string> = new Set([
  'back',
  'forward',
  'get',
  'navigate',
  'navigateTo',
  'newWindow',
  'refresh',
  'to',
  'url'
])

interface DueShot {
  taken: Promise<Shot>
  land: (shot: Shot) => void
  keep: boolean
  dropped?: boolean
}

/** Whether the next command waits for this one's screenshot: after a page load, so each page has a picture, and after a command that took long itself. */
export function keepsShot(command: string, tookMs: number): boolean {
  return LOADS_PAGE.has(command) || tookMs >= WORTH_WAITING_MS
}

/**
 * Screenshots taken beside the test instead of in its way. One runs at a time,
 * and begins once the test pauses; the requests made until then share it. The
 * page is the same for all of them as long as `beforeChange` is awaited before a
 * command that changes it: a shot not taken by then would show the page after
 * that command, so it is dropped, unless a request asked to keep it.
 */
export class PageShots {
  readonly #take: () => Promise<Shot>
  #running: DueShot | undefined
  #next: DueShot | undefined
  #pause: ReturnType<typeof setTimeout> | undefined

  constructor(take: () => Promise<Shot>) {
    this.#take = take
  }

  /** The page as it is after this call; undefined when the shot failed or was dropped. */
  request(keep = false): Promise<Shot> {
    this.#next ??= dueShot()
    const { taken } = this.#next
    this.#next.keep ||= keep
    this.#schedule()
    return taken
  }

  /** Before a command that can change the page: drops the shots nobody asked to keep and resolves once the others are taken; undefined when none is. */
  beforeChange(): Promise<unknown> | undefined {
    if (this.#next?.keep) {
      return this.#next.taken
    }
    clearTimeout(this.#pause)
    this.#pause = undefined
    this.#next?.land(undefined)
    this.#next = undefined
    if (this.#running?.keep) {
      return this.#running.taken
    }
    if (this.#running) {
      this.#running.dropped = true
    }
    return undefined
  }

  /** Takes every requested shot now and resolves once they are there; undefined when none is due. */
  settled(): Promise<unknown> | undefined {
    if (!this.#next) {
      return this.#running?.taken
    }
    return this.request(true)
  }

  #schedule(): void {
    if (this.#running || !this.#next) {
      return
    }
    if (this.#next.keep) {
      this.#begin(this.#next)
    } else {
      this.#pause ??= setTimeout(
        () => this.#next && this.#begin(this.#next),
        PAUSE_MS
      )
    }
  }

  #begin(shot: DueShot): void {
    clearTimeout(this.#pause)
    this.#pause = undefined
    this.#next = undefined
    this.#running = shot
    void this.#take()
      .catch(() => undefined)
      .then((picture) => {
        this.#running = undefined
        shot.land(shot.dropped ? undefined : picture)
        this.#schedule()
      })
  }
}

function dueShot(): DueShot {
  let land!: DueShot['land']
  const taken = new Promise<Shot>((resolve) => (land = resolve))
  return { taken, land, keep: false }
}
