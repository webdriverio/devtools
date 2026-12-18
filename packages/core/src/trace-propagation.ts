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

/** Holds the requests whose URL matches `urls` and continues each with the running attempt's `traceparent`. */
export async function propagateTraceContext(
  transport: PropagationTransport,
  urls: readonly string[],
  currentContext: () => TestTraceContext | undefined,
  log: CaptureCallLog
): Promise<void> {
  const intercept = transport.addIntercept({
    phases: ['beforeRequestSent'],
    urlPatterns: urls.map((pattern): InterceptUrlPattern => ({
      type: 'string',
      pattern
    }))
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
