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

export interface CompareRun {
  commands: readonly CommandLog[]
  requests: readonly NetworkRequest[]
}
