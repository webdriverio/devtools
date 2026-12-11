import type { NetworkRequest } from '@wdio/devtools-shared'

/**
 * The request hops (`networkRowId`) a replayed rerun answered from the
 * preserved run's recording, on one browser session. The responder notes a
 * hop before it sends the answer and forgets it if the browser refuses it, so
 * the hop's `responseCompleted` or `fetchError`, which the browser can only
 * send after the answer, always finds the note. Only answered hops are kept,
 * and each recorded response is served once, so it stays as small as the
 * recording.
 */
export class ReplayedRequests {
  #hops = new Set<string>()

  answering(rowId: string): void {
    this.#hops.add(rowId)
  }

  /** The browser refused the answer, so the request goes to the server. */
  refused(rowId: string): void {
    this.#hops.delete(rowId)
  }

  /** A reloaded session numbers its requests afresh, so the previous session's hops must not mark them. */
  clear(): void {
    this.#hops.clear()
  }

  /** The row, marked `replayed` when its hop was answered from the recording. */
  mark(rowId: string, row: NetworkRequest): NetworkRequest {
    return this.#hops.has(rowId) ? { ...row, replayed: true } : row
  }
}
