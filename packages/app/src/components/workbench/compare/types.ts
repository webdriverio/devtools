import type { CommandLog, NetworkRequest } from '@wdio/devtools-shared'

export type CompareSide = 'baseline' | 'latest'

export type NetworkDifference = 'order' | 'status' | 'body' | 'missing'

export interface SideRequest {
  request: NetworkRequest
  /** First command that started after the request finished; the command count if none did, null if it never finished. */
  finishedBefore: number | null
}

/** One request matched across the runs by key and occurrence (0-based, in start order). */
export interface NetworkComparison {
  key: string
  occurrence: number
  baseline?: SideRequest
  latest?: SideRequest
  differences: NetworkDifference[]
}

/** A request and its cross-run key; a page row that had a driver twin takes the twin's absolute key. */
export interface KeyedRequest {
  request: NetworkRequest
  key: string
}

export interface CompareRun {
  commands: readonly CommandLog[]
  requests: readonly NetworkRequest[]
}
