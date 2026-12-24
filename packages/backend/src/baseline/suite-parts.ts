/**
 * What each worker reported of a suite. Parallel workers can run tests of one
 * suite, as Cucumber's do a feature's scenarios and pytest-xdist's a file's
 * tests, and each reports only its own.
 */
export class SuiteParts {
  #children = new Map<string, Map<number | undefined, string[]>>()

  clear(): void {
    this.#children.clear()
  }

  /** Takes in one report and answers the suite's children by worker. A suite that starts again takes the place of the parts that ran the same children. */
  add(
    suite: string,
    worker: number | undefined,
    children: string[],
    startsAgain: boolean
  ): string[][] {
    const parts = this.#children.get(suite) ?? new Map()
    this.#children.set(suite, parts)
    if (startsAgain) {
      for (const [other, uids] of [...parts]) {
        if (uids.some((uid: string) => children.includes(uid))) {
          parts.delete(other)
        }
      }
    }
    if (children.length || !parts.has(worker)) {
      parts.set(worker, children)
    }
    return [...parts.values()].filter((uids) => uids.length)
  }
}
