/**
 * Which rerun a test's results come from. A test can be rerun while the worker
 * that first ran it is still busy with the rest of its file, and that worker
 * goes on reporting the test's old result with every suite it sends.
 */
import { WS_SCOPE } from '@wdio/devtools-shared'

import type { TimeWindowNode } from './types.js'

type Entry = { uid?: unknown; tests?: unknown; suites?: unknown }
type Row = { testUid?: string }

export class RerunOwners {
  #latest = 0
  /** Every test's, once a rerun ran them all. */
  #all = 0
  #owner = new Map<string, number>()

  /** The rerun started last; 0 is a run the dashboard did not start. */
  get latest(): number {
    return this.#latest
  }

  /** A run of its own replaced what the reruns had taken over. */
  clear(): void {
    this.#all = 0
    this.#owner.clear()
  }

  /** Hands an entry and everything in it to a new rerun; without a uid, every test. */
  start(
    uid: string | undefined,
    nodes: ReadonlyMap<string, TimeWindowNode>
  ): number {
    const rerun = ++this.#latest
    if (uid === undefined) {
      this.#all = rerun
      return rerun
    }
    const take = (entry: string) => {
      if (this.#owner.get(entry) !== rerun) {
        this.#owner.set(entry, rerun)
        nodes.get(entry)?.childUids.forEach(take)
      }
    }
    take(uid)
    return rerun
  }

  /** What a worker of `rerun` may still report of a message; undefined when a later rerun has taken all of it over. */
  own(scope: string | undefined, data: unknown, rerun: number): unknown {
    if (rerun >= this.#latest || !data || typeof data !== 'object') {
      return data
    }
    const taken = (uid: unknown) =>
      typeof uid === 'string' &&
      rerun < Math.max(this.#all, this.#owner.get(uid) ?? 0)
    switch (scope) {
      case 'suites':
        return this.#ownSuites(data, taken)
      case 'commands':
        return Array.isArray(data)
          ? someOf(data.filter((row?: Row) => !taken(row?.testUid)))
          : data
      case WS_SCOPE.replaceCommand:
        return taken((data as { command?: Row }).command?.testUid)
          ? undefined
          : data
      case WS_SCOPE.clearCommands:
        return taken((data as Row).testUid) ? undefined : data
      case WS_SCOPE.clearExecutionData:
        return taken((data as Entry).uid) ? undefined : data
      default:
        return data
    }
  }

  #ownSuites(data: object, taken: (uid: unknown) => boolean): unknown {
    const entries = (list: unknown): unknown =>
      Array.isArray(list)
        ? list
            .filter((entry?: Entry) => !taken(entry?.uid))
            .map((entry?: Entry) =>
              entry?.suites || entry?.tests
                ? {
                    ...entry,
                    tests: entries(entry.tests),
                    suites: entries(entry.suites)
                  }
                : entry
            )
        : list
    const chunks = [data].flat().map((chunk) =>
      Object.fromEntries(
        Object.entries(chunk ?? {}).flatMap(([uid, suite]) => {
          const [own] = entries([suite]) as unknown[]
          return own ? [[uid, own]] : []
        })
      )
    )
    return someOf(chunks.filter((chunk) => Object.keys(chunk).length))
  }
}

function someOf<T>(rows: T[]): T[] | undefined {
  return rows.length ? rows : undefined
}
