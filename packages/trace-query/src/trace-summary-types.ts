import type {
  FailureCause,
  TraceErrorKind,
  TraceSelection,
  TraceTarget
} from './types.js'

/** How a section names its trace, and the test a manifest opened it for. */
export interface TraceLabel {
  trace: string
  open: string
  test?: TraceSelection
}

/** One `openTrace` call: a zip, or the folder with the test its manifests name. */
export interface SummaryInput {
  location: string
  target?: TraceTarget
  /** The manifest's title for the test, which no trace can redact when its zip is missing, so messages leave it out. */
  title?: string
}

/** The failed action, or the step that failed on its own, a section is about. */
export interface SummaryFailure {
  kind: Extract<TraceErrorKind, 'action' | 'step'>
  /** The id the trace player's links name. */
  callId?: string
  title: string
  message: string
  /** A failed assertion's expected and received values, as JSON. */
  expected?: string
  actual?: string
  /** Where the test issued it, as `file:line`. */
  callSite?: string
  /** Why it most likely failed by the evidence recorded around it, strongest first; absent when nothing explains it. */
  causes?: FailureCause[]
  /** The numbered test source around the call, `>` marking its line. */
  source?: string[]
}

export interface SummaryRequest {
  method?: string
  url: string
  status?: number
  /** The browser's reason, such as `net::ERR_NAME_NOT_RESOLVED`. */
  statusText?: string
}

export interface FailedTestSummary {
  title: string
  specFile?: string
  /** The zip, relative to the working directory when it is inside it. */
  trace: string
  /** The command that opens the zip in the trace player. */
  open: string
  /** Absent when the manifest marks the test failed but its trace records no failed action or step, as for a failed hook. */
  failure?: SummaryFailure
  /** The requests and console errors are those around the failed action, since its trace holds other failures; otherwise they are the whole trace's. */
  aroundFailure?: true
  failedRequests: SummaryRequest[]
  omittedRequests?: number
  /** Error lines the page logged. */
  consoleErrors: string[]
  omittedConsoleErrors?: number
}

export interface SummaryReport {
  failedTests: FailedTestSummary[]
  /** Failed tests left out to keep the output within `--max-total-chars`. */
  omittedFailedTests?: number
  /** Zips read that hold no failed action or step and were not opened for a test a manifest marks failed. */
  passedTraces: string[]
  /** In JSON, `passedTraces` and `unreadable` are emptied and counted here when listing them would exceed `--max-total-chars`. */
  omittedPassedTraces?: number
  omittedUnreadable?: number
  /** Tests the artifacts manifests list that did not fail, and so are not summarized. */
  notFailedTests?: number
  /** A path, zip or test that could not be read, and why. */
  unreadable: { trace: string; error: string }[]
}

/** Where the command runs and writes; injected so tests run it in-process. */
export interface SummaryIo {
  cwd: string
  write(text: string): void
  /** Where a usage error goes, so it never lands in a job summary. */
  writeError(text: string): void
}
