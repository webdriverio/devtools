import type { TraceActionChild } from './trace-player.js'
import type { CommandLog, ConsoleLog, NetworkRequest } from './types.js'

export const FAILURE_CLUE = {
  BROWSER_GONE: 'browser-gone',
  NAVIGATION_FAILED: 'navigation-failed',
  INTERCEPTED: 'intercepted',
  STALE_ELEMENT: 'stale-element',
  HIDDEN_ELEMENT: 'hidden-element',
  DISABLED_ELEMENT: 'disabled-element',
  AMBIGUOUS_LOCATOR: 'ambiguous-locator',
  MISSING_ELEMENT: 'missing-element',
  FAILED_REQUEST: 'failed-request',
  PENDING_REQUEST: 'pending-request',
  PAGE_ERROR: 'page-error',
  PAGE_MESSAGE: 'page-message',
  READ_TOO_EARLY: 'read-too-early',
  DATA_NOT_SHOWN: 'data-not-shown',
  VALUE_DIFFERS: 'value-differs'
} as const

export type FailureClueKind = (typeof FAILURE_CLUE)[keyof typeof FAILURE_CLUE]

/** An element the page did have, offered where the failed locator matched none. */
export interface LocatorSuggestion {
  label: string
  selector: string
}

export interface FailureClue {
  kind: FailureClueKind
  /** 0 to 100: how directly this evidence explains the failure; the list is sorted by it. */
  weight: number
  headline: string
  detail?: string
  /** What to try, for a kind whose remedy does not depend on the app. */
  advice?: string
  /** The request the clue is about, for a link to its row. */
  requestId?: string
  /** Wall-clock ms of the console line the clue is about. */
  loggedAt?: number
  suggestions?: LocatorSuggestion[]
  /** The failed locator, for a failure that is about what it matched. */
  matched?: string
}

/** What the rules read; every part is what a live run and an opened trace both hold. */
export interface FailureEvidence {
  commands: readonly CommandLog[]
  networkRequests: readonly NetworkRequest[]
  consoleLogs: readonly ConsoleLog[]
  /** An opened trace's action tree, which says where a test began: its rows carry no test uid as a live run's do. */
  groups?: readonly TraceActionChild[]
}

/** The failed row with its evidence narrowed to its own test, up to when it failed. */
export interface FailureScene {
  failed: CommandLog
  message: string
  failedAt: number
  /** The test's rows before the failed one. */
  before: readonly CommandLog[]
  requests: readonly NetworkRequest[]
  /** When the page the test last asked for had loaded, with the scripts it needs. */
  loadedAt?: number
  /** When the page the failed row was on began to load. */
  pageSince?: number
  pageErrors: readonly ConsoleLog[]
  /** The failed assertion was waiting for the app to refuse something. */
  expectsProblem: boolean
  /** The page the failed row's snapshot shows. */
  pageUrl?: string
  /** An address on the app's own site: that page, or the first one the browser loaded. */
  siteUrl?: string
}
