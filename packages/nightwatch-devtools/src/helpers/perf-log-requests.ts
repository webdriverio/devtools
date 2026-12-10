import { MAX_TRACKED_REQUESTS } from '@wdio/devtools-core'
import type { NetworkRequest } from '@wdio/devtools-shared'

import {
  overlay,
  parseNetworkFromPerfLogs,
  perfLogRow,
  type LoadListedByLog,
  type NetworkEntry,
  type PerfLogEntry
} from './perfLogs.js'

/** A load listed open, under the id its row was listed with. */
export interface OpenLoad extends LoadListedByLog {
  id: string
}

/** What one read of the performance log adds to the session's rows. */
export interface PerfLogRead {
  /** Requests that finished, new to the session. */
  finished: NetworkEntry[]
  /** Rows an earlier read listed open, completed under the same id now their answer arrived. */
  completed: NetworkRequest[]
  /** Of those, the loads the page has not reported yet: it does at its next drain, and that row must not list the load twice. */
  unreported: LoadListedByLog[]
  /** Requests still waiting for their answer when the read ended, listed for the first time. */
  opened: NetworkRequest[]
}

/** An open row completed: the log's answer laid over the page's row when the
 *  page reported the load, so its clock and measured phases stay; the row
 *  keeps the id it was listed under. */
function completedRow(
  entry: NetworkEntry,
  pageRow: NetworkRequest | undefined
): NetworkRequest {
  return pageRow
    ? { ...overlay(pageRow, entry), id: entry.id }
    : perfLogRow(entry)
}

/**
 * The performance log returns each event once, so a request outlives the read
 * that saw it start. Its start is kept for the read that sees it finish, and a
 * request still open is listed meanwhile, as BiDi lists a request when it is
 * sent: one the test outlives (a slow API it timed out on) stays in the trace.
 */
export class PerfLogRequests {
  /** By CDP request id. */
  #inFlight = new Map<string, NetworkEntry>()
  /** Row ids listed with no answer yet. */
  #listedOpen = new Set<string>()
  /** The page's own row for a load listed open, by row id: its clock and measured phases stay the row's. */
  #pageRows = new Map<string, NetworkRequest>()

  read(logs: PerfLogEntry[]): PerfLogRead {
    const finished: NetworkEntry[] = []
    const completed: NetworkRequest[] = []
    const unreported: LoadListedByLog[] = []
    for (const entry of parseNetworkFromPerfLogs(logs, this.#inFlight)) {
      if (!this.#listedOpen.delete(entry.id)) {
        finished.push(entry)
        continue
      }
      const pageRow = this.#pageRows.get(entry.id)
      this.#pageRows.delete(entry.id)
      completed.push(completedRow(entry, pageRow))
      if (!pageRow) {
        unreported.push({ url: entry.url, timestamp: entry.timestamp })
      }
    }
    this.#bound()
    const opened = [...this.#inFlight.values()]
      .filter((entry) => !this.#listedOpen.has(entry.id))
      .map(perfLogRow)
    for (const entry of opened) {
      this.#listedOpen.add(entry.id)
    }
    return { finished, completed, unreported, opened }
  }

  /** The loads listed open whose page row is not held yet: the page reports each when it finishes, and that row must not list the load twice. */
  openLoads(): OpenLoad[] {
    return [...this.#inFlight.values()]
      .filter(
        (entry) =>
          this.#listedOpen.has(entry.id) && !this.#pageRows.has(entry.id)
      )
      .map(({ id, url, timestamp }) => ({ id, url, timestamp }))
  }

  /** The page's rows the drain took for `loads`, by the same index. */
  holdPageRows(loads: OpenLoad[], rows: (NetworkRequest | undefined)[]): void {
    loads.forEach((load, index) => {
      const row = rows[index]
      if (row) {
        this.#pageRows.set(load.id, row)
      }
    })
  }

  /** A replaced session numbers its requests afresh. */
  reset(): void {
    this.#inFlight.clear()
    this.#listedOpen.clear()
    this.#pageRows.clear()
  }

  /** As BiDi's tracked rows are bounded: one that never finishes is not held forever. */
  #bound(): void {
    for (const [requestId, entry] of this.#inFlight) {
      if (this.#inFlight.size <= MAX_TRACKED_REQUESTS) {
        return
      }
      this.#inFlight.delete(requestId)
      this.#listedOpen.delete(entry.id)
      this.#pageRows.delete(entry.id)
    }
  }
}
