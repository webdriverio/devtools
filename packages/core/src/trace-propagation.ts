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
  'addIntercept' | 'onBlockedRequest'
> & {
  continueRequest(params: ContinueRequestParams): Promise<unknown>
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

function traceparentHeaders(
  request: BlockedRequest,
  context: TestTraceContext | undefined
): BidiHeader[] | undefined {
  const headers = request.headers ?? []
  if (
    !context ||
    headers.some((header) => header.name.toLowerCase() === TRACEPARENT)
  ) {
    return undefined
  }
  return [
    ...headers,
    {
      name: TRACEPARENT,
      value: {
        type: 'string',
        value: formatTraceparent(context, context.traceFlags)
      }
    }
  ]
}

/** Holds the requests to `origins` and continues each with the running attempt's `traceparent`. */
export async function propagateTraceContext(
  transport: PropagationTransport,
  origins: readonly string[],
  currentContext: () => TestTraceContext | undefined,
  log: CaptureCallLog
): Promise<void> {
  const intercept = transport.addIntercept({
    phases: ['beforeRequestSent'],
    urlPatterns: originPatterns(origins)
  })

  const answer = async (request: BlockedRequest): Promise<void> => {
    try {
      const headers = traceparentHeaders(request, currentContext())
      await transport.continueRequest({
        request: request.request,
        ...(headers ? { headers } : {})
      })
    } catch (err) {
      log(
        'warn',
        `trace propagation: ${request.method} ${request.url} continued without traceparent (${errorMessage(err)})`
      )
      await transport
        .continueRequest({ request: request.request })
        .catch((again: unknown) =>
          log(
            'warn',
            `trace propagation: ${request.method} ${request.url} not continued (${errorMessage(again)})`
          )
        )
    }
  }

  transport.onBlockedRequest((request) => {
    intercept.then(
      (id) => {
        if (request.intercepts.includes(id)) {
          void answer(request)
        }
      },
      () => undefined
    )
  })
  await intercept
}
