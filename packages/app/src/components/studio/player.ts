import type { ReactiveController, ReactiveControllerHost } from 'lit'

import type { StoryStep } from './story.js'

export const SPEEDS = [0.5, 1, 2, 4]

/** A step stays up at least this long, however quick it was, so it can be seen. */
const LEAST_MS = 420
/** And at most this long: nobody replays a run to watch a wait. */
const MOST_MS = 1600

/** Goes through a story step by step, each for as long as it took within reason. */
export class StoryPlayer implements ReactiveController {
  readonly #host: ReactiveControllerHost
  /** Shows the step after the current one, and returns it; undefined at the end. */
  readonly #advance: () => StoryStep | undefined
  #timer?: ReturnType<typeof setTimeout>
  speed = 1

  constructor(
    host: ReactiveControllerHost,
    advance: () => StoryStep | undefined
  ) {
    this.#host = host
    this.#advance = advance
    host.addController(this)
  }

  hostDisconnected(): void {
    this.stop()
  }

  get playing(): boolean {
    return this.#timer !== undefined
  }

  play(current?: StoryStep): void {
    this.#wait(current)
    this.#host.requestUpdate()
  }

  stop(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#host.requestUpdate()
  }

  changeSpeed(by: number): void {
    const at = SPEEDS.indexOf(this.speed) + by
    this.speed = SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, at))]
    this.#host.requestUpdate()
  }

  #wait(step: StoryStep | undefined): void {
    clearTimeout(this.#timer)
    const { startTime, timestamp } = step?.command ?? {}
    const took = startTime && timestamp ? timestamp - startTime : 0
    const shown = Math.min(MOST_MS, Math.max(LEAST_MS, took)) / this.speed
    this.#timer = setTimeout(() => {
      const next = this.#advance()
      if (next) {
        this.#wait(next)
      } else {
        this.stop()
      }
    }, shown)
  }
}
