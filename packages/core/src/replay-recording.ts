import {
  BASELINE_RESPONSES_TIMEOUT_MS,
  baselineResponsesPath,
  REUSE_ENV,
  replaysInOrder,
  type BaselineResponsesResponse,
  type RecordedRequest,
  type ReplayOrder,
  type ReplayResponse
} from '@wdio/devtools-shared'

import type { CaptureCallLog } from './capture-call-guard.js'
import { errorMessage } from './error.js'

/** What a replayed rerun serves: the preserved run's responses, and the order to release them in when it recorded one. */
export interface ReplayRecording {
  responses: ReplayResponse[]
  /** Every request the preserved run made; absent from a backend that predates the list. */
  requests?: RecordedRequest[]
  order?: ReplayOrder
  /** The rerun asked for a strict replay (`REUSE_ENV.REPLAY_STRICT`). */
  strict?: boolean
}

/** The preserved run's recording when this process is a replayed rerun; undefined otherwise or when unreachable. */
export async function fetchReplayRecording(
  log: CaptureCallLog,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<ReplayRecording | undefined> {
  const testUid = env[REUSE_ENV.REPLAY_FROM]
  const host = env[REUSE_ENV.HOST]
  const port = env[REUSE_ENV.PORT]
  if (!testUid || !host || !port) {
    return undefined
  }
  try {
    const res = await fetchImpl(
      `http://${host}:${port}${baselineResponsesPath(testUid)}`,
      { signal: AbortSignal.timeout(BASELINE_RESPONSES_TIMEOUT_MS) }
    )
    const body = (res.ok ? await res.json() : undefined) as
      BaselineResponsesResponse | undefined
    if (!Array.isArray(body?.responses)) {
      log(
        'warn',
        `replay: the backend has no recorded responses (${res.status}); requests go to the server`
      )
      return undefined
    }
    return {
      responses: body.responses,
      ...(Array.isArray(body.requests) ? { requests: body.requests } : {}),
      ...(env[REUSE_ENV.REPLAY_STRICT] === '1' ? { strict: true } : {}),
      ...(body.order &&
      replaysInOrder({
        orderEvents: body.order.events,
        commands: body.order.commands ?? []
      })
        ? { order: body.order }
        : {})
    }
  } catch (err) {
    log(
      'warn',
      `replay: could not read the recorded responses (${errorMessage(err)}); requests go to the server`
    )
    return undefined
  }
}
