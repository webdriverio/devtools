import { workerOf } from '@wdio/devtools-shared'

/** How long a parallel worker's page may stand still before the preview moves to one that changes. */
export const QUIET_MS = 3000

/** What the preview applies to follow the page: a rebuild at the newest mutation, or the new ones from `from` to `to`. */
export interface FollowStep {
  rebuild: boolean
  from: number
  to: number
}

/** A live run's preview follows the page, or one that builds its content after load shows its empty first document. */
export class LiveFollow {
  #on = false
  /** The list was seen empty since its last run started: the next run's list is watched as it grows. */
  #watching = false
  /** A row or mutation was selected in this run, even before its first capture: nothing follows until the next run. */
  #pinned = false
  /** Every run starts with a new empty list, so a different empty list is a run starting even if the last captured nothing. */
  #lastEmpty: unknown
  #through = -1
  /** The mutation at `#through`: another one there means a rerun took its old rows out of the list. */
  #applied: unknown
  /** The list's first mutation: a different one means a new run's list. */
  #first: unknown
  /** The document the applied state lives in: a new one (the view swapped it) is rebuilt. */
  #target: unknown

  /** The worker whose page is followed, when several run at once. */
  #worker: number | undefined
  /** The followed page's last change, and when it arrived: by this clock, since a remote browser's may be off. */
  #last: unknown
  #lastAt = 0

  get following(): boolean {
    return this.#on
  }

  /** Notes the list before it renders: an empty one arms following, a new run's list starts it when armed and `live`. */
  observe(mutations: readonly unknown[], live: boolean): void {
    if (!mutations.length) {
      if (mutations !== this.#lastEmpty) {
        this.#lastEmpty = mutations
        this.#pinned = false
      }
      this.#watching = !this.#pinned
      return
    }
    if (mutations[0] !== this.#first) {
      this.#first = mutations[0]
      this.#on = (this.#on || this.#watching) && live
      this.#watching = false
      this.#through = -1
      this.#target = undefined
    }
  }

  /** A row or mutation was selected: the preview stays on it until the next run. */
  stop(): void {
    this.#on = false
    this.#pinned = true
    this.#watching = false
  }

  /** A rerun of some tests goes on in the list there is, which never was empty. */
  start(): void {
    if (!this.#on) {
      this.#on = true
      this.#pinned = false
      this.#through = -1
    }
  }

  /** The followed page's own mutations: parallel workers each change another page. `waiting` when another page changed since, to be asked again once this one has been quiet long enough. A `watched` worker's page is followed whatever the others do. */
  page<T extends object>(
    mutations: readonly T[],
    now: number = Date.now(),
    watched?: number
  ): { own: readonly T[]; waiting: boolean } {
    if (watched !== undefined) {
      const own = mutations.filter((m) => workerOf(m) === watched)
      this.#through = watched === this.#worker ? this.#through : -1
      this.#worker = watched
      return { own, waiting: false }
    }
    const newest = mutations[mutations.length - 1]
    const own = mutations.filter((m) => workerOf(m) === this.#worker)
    const last = own[own.length - 1]
    if (!newest || newest === last) {
      return { own, waiting: false }
    }
    if (last !== this.#last) {
      this.#last = last
      this.#lastAt = now
    }
    if (last && now - this.#lastAt <= QUIET_MS) {
      return { own, waiting: true }
    }
    this.#worker = workerOf(newest)
    this.#through = -1
    return {
      own: mutations.filter((m) => workerOf(m) === this.#worker),
      waiting: false
    }
  }

  /** The page goes on in another document, drawn up to the step applied last. */
  moveTo(target: unknown): void {
    this.#target = target
  }

  /** The step that brings `target` up to the newest of `mutations`, or undefined when there is nothing to apply. */
  next(
    mutations: readonly unknown[],
    target: object | undefined
  ): FollowStep | undefined {
    if (!this.#on || !mutations.length || !target) {
      return undefined
    }
    const to = mutations.length - 1
    const rebuild =
      this.#through < 0 ||
      target !== this.#target ||
      mutations[this.#through] !== this.#applied
    if (!rebuild && to <= this.#through) {
      return undefined
    }
    const from = this.#through + 1
    this.#through = to
    this.#applied = mutations[to]
    this.#target = target
    return { rebuild, from, to }
  }
}
