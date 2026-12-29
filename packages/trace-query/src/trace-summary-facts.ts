import { parseCallSource } from '@wdio/devtools-shared'
import { MIN_QUERY_CHARS, TRACE_ERROR_KIND } from './constants.js'
import { traceConsole } from './console.js'
import { traceErrors } from './errors.js'
import { traceActionWithCauses, traceFailureCauses } from './failure-causes.js'
import { traceNetwork } from './network.js'
import type {
  FailedTestSummary,
  SummaryFailure,
  SummaryRequest,
  TraceLabel
} from './trace-summary-types.js'
import type {
  ActionWindow,
  TraceError,
  TraceHandle,
  TraceSelection
} from './types.js'

const RELATIVE_URL = /^[/?#]/

function isFailure(error: TraceError): boolean {
  return (
    error.kind === TRACE_ERROR_KIND.ACTION ||
    error.kind === TRACE_ERROR_KIND.STEP
  )
}

function failuresOf(handle: TraceHandle): TraceError[] {
  const failures: TraceError[] = []
  let cursor: string | undefined
  do {
    const page = traceErrors(handle, { cursor })
    failures.push(...page.items.filter(isFailure))
    cursor = page.nextCursor
  } while (cursor !== undefined)
  return failures
}

async function failureOf(
  handle: TraceHandle,
  error: TraceError,
  maxChars: number
): Promise<{ failure: SummaryFailure; test?: string }> {
  const kind = error.kind === TRACE_ERROR_KIND.STEP ? 'step' : 'action'
  if (kind === 'step' || error.callId === undefined) {
    const title = error.title ?? error.message
    const { callId, message } = error
    const causes = callId
      ? await traceFailureCauses(handle, callId, { maxChars })
      : []
    return {
      failure: {
        kind,
        callId,
        title,
        message,
        ...(causes.length ? { causes } : {})
      },
      test: title
    }
  }
  const detail = await traceActionWithCauses(handle, error.callId, { maxChars })
  const { expected, actual, message = error.message } = detail.error ?? {}
  return {
    failure: {
      kind,
      callId: detail.callId,
      title: detail.title,
      message,
      ...(expected === undefined ? {} : { expected }),
      ...(actual === undefined ? {} : { actual }),
      ...(detail.callSite ? { callSite: detail.callSite } : {}),
      ...(detail.causes ? { causes: detail.causes } : {}),
      ...(detail.source ? { source: detail.source } : {})
    },
    test: detail.test?.at(-1)
  }
}

function requestsOf(
  handle: TraceHandle,
  around: ActionWindow,
  maxChars: number
): Pick<FailedTestSummary, 'failedRequests' | 'omittedRequests'> {
  const page = traceNetwork(handle, { ...around, status: ['error'], maxChars })
  const failedRequests = page.items.map(
    ({ method, url, status, statusText }): SummaryRequest => ({
      ...(method ? { method } : {}),
      url: page.origin && RELATIVE_URL.test(url) ? page.origin + url : url,
      ...(status === undefined ? {} : { status }),
      ...(statusText ? { statusText } : {})
    })
  )
  const omitted = page.total - failedRequests.length
  return { failedRequests, ...(omitted ? { omittedRequests: omitted } : {}) }
}

function consoleErrorsOf(
  handle: TraceHandle,
  around: ActionWindow,
  maxChars: number
): Pick<FailedTestSummary, 'consoleErrors' | 'omittedConsoleErrors'> {
  const page = traceConsole(handle, {
    ...around,
    sources: ['browser'],
    maxChars
  })
  const consoleErrors = page.items.map((line) => line.text)
  const omitted = page.total - consoleErrors.length
  return {
    consoleErrors,
    ...(omitted ? { omittedConsoleErrors: omitted } : {})
  }
}

function share(maxChars: number, part: number): number {
  return Math.max(MIN_QUERY_CHARS, Math.floor(maxChars * part))
}

/** A test the manifest marks failed whose trace records no failed action or step for it, as for a failed hook, with the whole trace's failed requests and console errors, each cut to a quarter of `maxChars`. */
export function unrecordedFailureOf(
  handle: TraceHandle,
  { title, specFile }: TraceSelection,
  { trace, open }: TraceLabel,
  maxChars: number
): FailedTestSummary {
  return {
    title,
    specFile,
    trace,
    open,
    ...requestsOf(handle, {}, share(maxChars, 1 / 4)),
    ...consoleErrorsOf(handle, {}, share(maxChars, 1 / 4))
  }
}

/** Each failed action or step in a trace with the facts that explain it, each query cut to its share of `maxChars`: half for the failure, a quarter each for requests and console errors. */
export async function recordedFailuresOf(
  handle: TraceHandle,
  label: TraceLabel,
  maxChars: number
): Promise<FailedTestSummary[]> {
  const failures = failuresOf(handle)
  const ownTest = label.test && !label.test.sharedZip ? label.test : undefined
  const summaries: FailedTestSummary[] = []
  for (const error of failures) {
    const { failure, test } = await failureOf(
      handle,
      error,
      share(maxChars, 1 / 2)
    )
    // With several failures in one zip, only the time around each failed action is its own.
    const around =
      failures.length > 1 && failure.kind === 'action' && failure.callId
        ? { action: failure.callId }
        : {}
    const specFile =
      ownTest?.specFile ??
      (failure.callSite && parseCallSource(failure.callSite)?.file)
    summaries.push({
      title: ownTest?.title ?? test ?? failure.title,
      ...(specFile ? { specFile } : {}),
      trace: label.trace,
      open: label.open,
      failure,
      ...(around.action ? { aroundFailure: true as const } : {}),
      ...requestsOf(handle, around, share(maxChars, 1 / 4)),
      ...consoleErrorsOf(handle, around, share(maxChars, 1 / 4))
    })
  }
  return summaries
}
