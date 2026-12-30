import type { NetworkRequest } from '@wdio/devtools-shared'
import { arrayHeadersToObject } from './bidi-headers.js'
import { errorMessage } from './error.js'
import { getRequestType } from './net.js'
import { hopRowId } from './network-row-id.js'

interface ResponseStartedEvent {
  redirectCount?: number
  request?: { request?: string }
  id?: string
  response?: {
    status?: number
    statusText?: string
    headers?: unknown
    mimeType?: string
  }
}

/** What `network.responseStarted` reported for a hop: kept until a fetch error
 *  closes that hop, because Chrome cancels a script body once its status is an
 *  error and BiDi then sends `fetchError`, not `responseCompleted`. A hop that
 *  completes can no longer fail, so `responseCompleted` frees its entry. */
export interface StartedResponse {
  status: number
  statusText?: string
  responseHeaders?: Record<string, string>
  mimeType?: string
}

/** Started responses kept per session. Only hops still loading are kept, so
 *  the cap is reached only by this many unfinished responses at once. */
const MAX_STARTED_RESPONSES = 256

/** Keep a hop's started response, whether or not its request row exists yet:
 *  Chrome can deliver `responseStarted` before `beforeRequestSent`. */
export function handleBidiResponseStarted(
  rawEvent: unknown,
  started: Map<string, StartedResponse>,
  log: (level: 'warn', message: string) => void
): void {
  const event = rawEvent as ResponseStartedEvent
  try {
    const rowId = hopRowId(event)
    const status = Number(event?.response?.status)
    if (!rowId || !status) {
      return
    }
    started.set(rowId, {
      status,
      statusText: event?.response?.statusText,
      responseHeaders: arrayHeadersToObject(event?.response?.headers),
      mimeType: event?.response?.mimeType
    })
    if (started.size > MAX_STARTED_RESPONSES) {
      started.delete(started.keys().next().value as string)
    }
  } catch (err) {
    log('warn', `responseStarted threw: ${errorMessage(err)}`)
  }
}

/** An open fetch/XHR row with its started answer, or undefined: a stream, or a call whose body the page never reads,
 *  may never complete, and then still reads as answered instead of as waiting. */
export function startedCall(
  row: NetworkRequest | undefined,
  answer: StartedResponse | undefined
): NetworkRequest | undefined {
  if (!row || !answer || row.destination !== '' || row.status !== undefined) {
    return undefined
  }
  const { status, statusText, responseHeaders, mimeType } = answer
  return {
    ...row,
    status,
    statusText,
    ...(responseHeaders ? { responseHeaders } : {}),
    type: getRequestType(row.url, mimeType)
  }
}

/** Free a hop's started response once `network.responseCompleted` closes it:
 *  a finished hop no longer needs its answer, and keeping it would push out
 *  the answer of a slow hop that can still fail. */
export function forgetStartedResponse(
  rawEvent: unknown,
  started: Map<string, StartedResponse>
): void {
  const rowId = hopRowId(rawEvent)
  if (rowId) {
    started.delete(rowId)
  }
}

/** The status, headers and type a failed hop closes with: what its started
 *  response reported, else status 0 with the browser's error text. */
export function failedRowFields(
  url: string,
  errorText: string,
  answered: StartedResponse | undefined
): Pick<NetworkRequest, 'status' | 'statusText' | 'error' | 'responseHeaders'> &
  Partial<Pick<NetworkRequest, 'type'>> {
  if (!answered) {
    return { status: 0, statusText: errorText, error: errorText }
  }
  return {
    status: answered.status,
    statusText: answered.statusText ?? errorText,
    error: errorText,
    ...(answered.responseHeaders
      ? { responseHeaders: answered.responseHeaders }
      : {}),
    type: getRequestType(url, answered.mimeType)
  }
}
