import type { CommandLog, NetworkRequest } from '@wdio/devtools-shared'

export type CompareSide = 'baseline' | 'latest'

export type NetworkDifference = 'order' | 'status' | 'body' | 'missing'

export interface SideRequest {
  request: NetworkRequest
  /** First command that started after the request finished; the command count if none did, null if it never finished. */
  finishedBefore: number | null
  /** The host of a page row listed by path, taken from its driver twin. */
  host?: string
}

/** One request matched across the runs by key and occurrence (0-based, in start order). */
export interface NetworkComparison {
  key: string
  occurrence: number
  baseline?: SideRequest
  latest?: SideRequest
  differences: NetworkDifference[]
  /** The host the request went to, for display: the key leaves it out because a test server's port changes per run. */
  host?: string
  /** Sent to another site than the page under test's (ads, analytics, fonts). */
  thirdParty: boolean
  /** The baseline's response holds the value its failed assertion received. */
  carriesFailureValue: boolean
}

/** A request and its cross-run key; a page row that had a driver twin takes the twin's absolute key. */
export interface KeyedRequest {
  request: NetworkRequest
  key: string
  /** The host of a page row listed by path, taken from its driver twin. */
  host?: string
}

export interface CompareRun {
  commands: readonly CommandLog[]
  requests: readonly NetworkRequest[]
}
