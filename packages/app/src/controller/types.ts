import type { SuiteStats, TestStats } from '@wdio/reporter'
import type { TestStatus } from '@wdio/devtools-shared'

// SocketMessage / WsScope / WsPayloadFor are the WS wire format and live in
// @wdio/devtools-shared (CLAUDE.md § Layering). Re-exported here for back-compat with
// existing import sites; new code should import from shared directly.
export type {
  ControlScope,
  ClearExecutionDataWsPayload,
  SocketMessage,
  TraceScope,
  WsMessageScope,
  WsPayloadFor
} from '@wdio/devtools-shared'

export type TestStatsFragment = Omit<Partial<TestStats>, 'uid' | 'state'> & {
  uid: string
  state?: TestStatus
  callSource?: string
  featureFile?: string
  featureLine?: number
  file?: string
  /** Set on a row that stands for a failed hook rather than a test. */
  hook?: boolean
  /** The connection that reported it live. */
  worker?: number
  /** It failed since Run all, and passed when it ran again. */
  retried?: boolean
}

export type SuiteStatsFragment = Omit<
  Partial<SuiteStats>,
  'uid' | 'tests' | 'suites'
> & {
  uid: string
  state?: TestStatus
  tests?: TestStatsFragment[]
  suites?: SuiteStatsFragment[]
  callSource?: string
  featureFile?: string
  featureLine?: number
  type?: string
  file?: string
  /** Set only by a stop that failed the suite with no test left to say why. */
  error?: TestStatsFragment['error']
}
