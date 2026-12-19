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
  /** The list's first mutation: a different one means a new run's list. */
  #first: unknown
  /** The document the applied state lives in: a new one (the view swapped it) is rebuilt. */
  #target: unknown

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
      this.#on = this.#watching && live
      this.#watching = false
      this.#through = -1
      this.#target = undefined
    }
  }

  /** The shown session changed: the next list is watched as a run that starts, as after a first capture. */
  reset(): void {
    this.#on = false
    this.#pinned = false
    this.#watching = true
    this.#through = -1
    this.#first = undefined
    this.#target = undefined
  }

  /** A row or mutation was selected: the preview stays on it until the next run. */
  stop(): void {
    this.#on = false
    this.#pinned = true
    this.#watching = false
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
    const rebuild = this.#through < 0 || target !== this.#target
    if (!rebuild && to <= this.#through) {
      return undefined
    }
    const from = this.#through + 1
    this.#through = to
    this.#target = target
    return { rebuild, from, to }
  }
}
