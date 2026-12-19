import { formatTraceparent, type TestTraceContext } from '@wdio/devtools-shared'

import type { CaptureCallLog } from './capture-call-guard.js'
import { errorMessage } from './error.js'
import type {
  BidiHeader,
  BlockedRequest,
  InterceptUrlPattern
} from './network-replay-bidi.js'
import type { InterceptTransport } from './network-replay.js'
import { resolveParentTraceContext, type AttemptIds } from './trace-context.js'

export interface ContinueRequestParams {
  request: string
  headers?: BidiHeader[]
}

export type PropagationTransport = Pick<
  InterceptTransport,
  'addIntercept' | 'onBlockedRequest' | 'removeIntercept'
> & {
  continueRequest(params: ContinueRequestParams): Promise<unknown>
}

export interface PropagationStopOptions {
  sessionGone?: boolean
}

export type PropagationStop = (
  options?: PropagationStopOptions
) => Promise<void>

export interface CdpRequestPaused {
  requestId: string
  request: { url: string; headers: Record<string, string> }
}

export interface CdpFetchSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>
  on(
    event: 'Fetch.requestPaused',
    listener: (event: CdpRequestPaused) => void
  ): unknown
  off(
    event: 'Fetch.requestPaused',
    listener: (event: CdpRequestPaused) => void
  ): unknown
}

const TRACEPARENT = 'traceparent'
const SAMPLED_TRACE_FLAGS = 0x01
// An omitted BiDi port component matches any port, so a default port is written out.
const DEFAULT_PORTS: Record<string, string> = { http: '80', https: '443' }

/** A BiDi pattern for each origin: its scheme, host and port. The pattern omits the path, so it matches any path. */
export function originPatterns(
  origins: readonly string[]
): InterceptUrlPattern[] {
  return origins.map((origin) => {
    const url = parseOrigin(origin)
    const protocol = url.protocol.slice(0, -1)
    const port = url.port || DEFAULT_PORTS[protocol]
    return {
      type: 'pattern',
      protocol,
      hostname: url.hostname,
      ...(port ? { port } : {})
    }
  })
}

function parseOrigin(origin: string): URL {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    throw new Error(`otel.propagateTo entry "${origin}" is not a URL`)
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error(
      `otel.propagateTo entry "${origin}" must be an origin (scheme://host[:port]) with no path, query or hash`
    )
  }
  return url
}

/** The context an attempt's requests carry: the CI parent's sampling decision when the run has one, else sampled. */
export function attemptTraceContext(ids: AttemptIds): TestTraceContext {
  return {
    ...ids,
    traceFlags: resolveParentTraceContext()?.traceFlags ?? SAMPLED_TRACE_FLAGS
  }
}

function traceparentValue(
  context: TestTraceContext | undefined,
  presentNames: string[]
): string | undefined {
  if (
    !context ||
    presentNames.some((name) => name.toLowerCase() === TRACEPARENT)
  ) {
    return undefined
  }
  return formatTraceparent(context, context.traceFlags)
}

function bidiHeaders(
  request: BlockedRequest,
  context: TestTraceContext | undefined
): BidiHeader[] | undefined {
  const headers = request.headers ?? []
  const value = traceparentValue(
    context,
    headers.map((header) => header.name)
  )
  return value === undefined
    ? undefined
    : [...headers, { name: TRACEPARENT, value: { type: 'string', value } }]
}

function cdpHeaders(
  headers: Record<string, string>,
  context: TestTraceContext | undefined
): { name: string; value: string }[] | undefined {
  const value = traceparentValue(context, Object.keys(headers))
  return value === undefined
    ? undefined
    : [
        ...Object.entries(headers).map(([name, headerValue]) => ({
          name,
          value: headerValue
        })),
        { name: TRACEPARENT, value }
      ]
}

async function continueTraced<Header>(
  target: string,
  headersOf: () => Header[] | undefined,
  continueWith: (headers: Header[] | undefined) => Promise<unknown>,
  log: CaptureCallLog
): Promise<void> {
  try {
    await continueWith(headersOf())
  } catch (err) {
    log(
      'warn',
      `trace propagation: ${target} continued without traceparent (${errorMessage(err)})`
    )
    await continueWith(undefined).catch((again: unknown) =>
      log(
        'warn',
        `trace propagation: ${target} not continued (${errorMessage(again)})`
      )
    )
  }
}

function once(stop: PropagationStop): PropagationStop {
  let done = false
  return async (options) => {
    if (done) {
      return
    }
    done = true
    await stop(options)
  }
}

/** Holds the requests to `origins` and continues each with the running attempt's `traceparent`. */
export async function propagateTraceContext(
  transport: PropagationTransport,
  origins: readonly string[],
  currentContext: () => TestTraceContext | undefined,
  log: CaptureCallLog
): Promise<PropagationStop> {
  const intercept = transport.addIntercept({
    phases: ['beforeRequestSent'],
    urlPatterns: originPatterns(origins)
  })

  const answer = (request: BlockedRequest): Promise<void> =>
    continueTraced(
      `${request.method} ${request.url}`,
      () => bidiHeaders(request, currentContext()),
      (headers) =>
        transport.continueRequest({
          request: request.request,
          ...(headers ? { headers } : {})
        }),
      log
    )

  const stopListening = transport.onBlockedRequest((request) => {
    intercept.then(
      (id) => {
        if (request.intercepts.includes(id)) {
          void answer(request)
        }
      },
      () => undefined
    )
  })
  const id = await intercept
  return once(async (options) => {
    stopListening()
    if (options?.sessionGone) {
      return
    }
    await transport
      .removeIntercept(id)
      .catch((err: unknown) =>
        log(
          'warn',
          `trace propagation: could not remove intercept ${id} (${errorMessage(err)})`
        )
      )
  })
}

/**
 * Holds the requests to `origins` through CDP's Fetch domain and continues each with the running attempt's `traceparent`.
 * Used on Chromium: a request held over BiDi deadlocks a classic click on ChromeDriver and EdgeDriver.
 */
export async function propagateTraceContextViaCdp(
  session: CdpFetchSession,
  origins: readonly string[],
  currentContext: () => TestTraceContext | undefined,
  log: CaptureCallLog
): Promise<PropagationStop> {
  const patterns = origins.flatMap((origin) => {
    const urlPattern = `${escapeGlob(parseOrigin(origin).origin)}/*`
    return ['XHR', 'Fetch'].map((resourceType) => ({
      urlPattern,
      resourceType,
      requestStage: 'Request'
    }))
  })

  const listener = (event: CdpRequestPaused): void => {
    void continueTraced(
      event.request.url,
      () => cdpHeaders(event.request.headers, currentContext()),
      (headers) =>
        session.send('Fetch.continueRequest', {
          requestId: event.requestId,
          ...(headers ? { headers } : {})
        }),
      log
    )
  }
  session.on('Fetch.requestPaused', listener)
  try {
    await session.send('Fetch.enable', { patterns })
  } catch (err) {
    session.off('Fetch.requestPaused', listener)
    throw err
  }
  return once(async (options) => {
    session.off('Fetch.requestPaused', listener)
    if (options?.sessionGone) {
      return
    }
    await session
      .send('Fetch.disable')
      .catch((err: unknown) =>
        log(
          'warn',
          `trace propagation: could not disable Fetch (${errorMessage(err)})`
        )
      )
  })
}

function escapeGlob(text: string): string {
  return text.replace(/[*?\\]/g, '\\$&')
}
