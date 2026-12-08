import type { NetworkRequest } from '@wdio/devtools-shared'
import { arrayHeadersToObject } from './bidi-headers.js'
import { errorMessage } from './error.js'
import { getRequestType } from './net.js'
import { networkRowId } from './network-row-id.js'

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
 *  error and BiDi then sends `fetchError`, not `responseCompleted`. */
export interface StartedResponse {
  status: number
  statusText?: string
  responseHeaders?: Record<string, string>
  mimeType?: string
}

/** Started responses kept per session: a fetch error follows its response
 *  within milliseconds, so only the latest few can still be claimed. */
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
    const requestId = String(event?.request?.request ?? event?.id ?? '')
    const status = Number(event?.response?.status)
    if (!requestId || !status) {
      return
    }
    started.set(networkRowId(requestId, event?.redirectCount), {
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
