import { REPLAY_MAX_BLOCKED, type ReplayReport } from '@wdio/devtools-shared'

/** The requests a replay kept from the server, refused in the page or failed at the intercept, as "METHOD url": the
 *  whole run's, for its end note, and those since the last report, for the running test's. Each list keeps its first
 *  `REPLAY_MAX_BLOCKED`, so a page stuck retrying one is listed by its first tries. */
export class BlockedRequests {
  #all: string[] = []
  #sinceReport: string[] = []

  /** Notes what a drain (`replayBlocked`, untyped from the page) or the intercept reports; anything but a string is not a request. */
  note(requests: unknown): void {
    if (!Array.isArray(requests)) {
      return
    }
    for (const request of requests) {
      if (typeof request !== 'string') {
        continue
      }
      for (const list of [this.#all, this.#sinceReport]) {
        if (list.length < REPLAY_MAX_BLOCKED) {
          list.push(request)
        }
      }
    }
  }

  /** Every request blocked so far in the run. */
  get all(): readonly string[] {
    return this.#all
  }

  /** The report's part: the requests blocked since the last report, which start afresh; nothing when none were. */
  take(): Pick<ReplayReport, 'blocked'> {
    const blocked = this.#sinceReport.splice(0)
    return blocked.length > 0 ? { blocked } : {}
  }
}
