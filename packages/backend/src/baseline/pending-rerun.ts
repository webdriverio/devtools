import { RUN_ALL_UID } from '@wdio/devtools-shared'

import type { TimeWindowNode } from './types.js'

/** The finished tests a rerun was launched for, each with the start of the attempt it replaces. */
type Waiting = ReadonlyMap<string, number | undefined>

/**
 * The tests whose rerun was launched and has not reported them yet. Until it
 * does, the run still holds the result the rerun is about to replace, which an
 * AI reading the run would take for the rerun's own.
 */
export class PendingRerun {
  #waiting: Waiting = new Map()

  /** The rerun launched last, for `end` to tell it from an earlier one. */
  get current(): Waiting {
    return this.#waiting
  }

  start(uid: string, nodes: ReadonlyMap<string, TimeWindowNode>): void {
    const waiting = new Map<string, number | undefined>()
    const add = (node: TimeWindowNode | undefined) => {
      if (node?.kind === 'test' && node.end !== undefined) {
        waiting.set(node.uid, node.start)
      }
      node?.childUids.forEach((child) => add(nodes.get(child)))
    }
    if (uid === RUN_ALL_UID) {
      nodes.forEach(add)
    } else {
      add(nodes.get(uid))
    }
    this.#waiting = waiting
  }

  /** The rerun is over, so a test it never ran keeps its last result. Ignored for a rerun another has replaced. */
  end(rerun: Waiting = this.#waiting): void {
    if (rerun === this.#waiting) {
      this.#waiting = new Map()
    }
  }

  waits(node: TimeWindowNode | undefined): boolean {
    return (
      node !== undefined &&
      this.#waiting.has(node.uid) &&
      this.#waiting.get(node.uid) === node.start
    )
  }
}
