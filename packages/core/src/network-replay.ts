import {
  BASELINE_RESPONSES_TIMEOUT_MS,
  baselineResponsesPath,
  REUSE_ENV,
  type BaselineResponsesResponse,
  type ReplayResponse
} from '@wdio/devtools-shared'

import {
  BIDI_SETUP_TIMEOUT_MS,
  type CaptureCallLog
} from './capture-call-guard.js'
import { errorMessage } from './error.js'
import { networkRowId } from './network-row-id.js'
import type { ReplayedRequests } from './replayed-requests.js'
import { withTimeout } from './with-timeout.js'

/** A request the browser holds at `beforeRequestSent` until an intercept answers it. */
export interface BlockedRequest {
  request: string
  method: string
  url: string
  intercepts: readonly string[]
  /** The network row this hop lands on (`networkRowId`), so an answer from the recording can mark it. */
  rowId: string
}

/** BiDi `network.addIntercept` parameters. */
export interface AddInterceptParams {
  phases: ['beforeRequestSent']
  urlPatterns: { type: 'string'; pattern: string }[]
}

/** BiDi `network.provideResponse` parameters. */
export interface ProvideResponseParams {
  request: string
  statusCode: number
  reasonPhrase?: string
  headers: { name: string; value: { type: 'string'; value: string } }[]
  body: { type: 'string'; value: string }
}

/** The BiDi commands and event a replayed rerun needs, from whichever client the framework drives. */
export interface InterceptTransport {
  addIntercept(params: AddInterceptParams): Promise<string>
  removeIntercept(intercept: string): Promise<unknown>
  onBlockedRequest(listener: (blocked: BlockedRequest) => void): void
  provideResponse(params: ProvideResponseParams): Promise<unknown>
  continueRequest(request: string): Promise<unknown>
}

const keyOf = (method: string, url: string) => `${method.toUpperCase()} ${url}`

/** Picks the recorded response for each request, counting calls per method and URL from the first test's start. */
export class ReplayResponder {
  #byKey = new Map<string, Map<number, ReplayResponse>>()
  #calls = new Map<string, number>()
  #counting = false
  #pageLoadUrls = new Set<string>()

  constructor(responses: readonly ReplayResponse[]) {
    for (const response of responses) {
      if (response.pageLoad) {
        this.#pageLoadUrls.add(response.url)
      }
      const key = keyOf(response.method, response.url)
      const byOccurrence = this.#byKey.get(key) ?? new Map()
      byOccurrence.set(response.occurrence, response)
      this.#byKey.set(key, byOccurrence)
    }
  }

  /** The URLs worth intercepting, once each in recorded order; any other request is never held, nor a page load's URL where `pageLoads` is false. */
  urls(pageLoads = true): string[] {
    return [
      ...new Set(
        [...this.#byKey.keys()].map((key) => key.slice(key.indexOf(' ') + 1))
      )
    ].filter((url) => pageLoads || !this.#pageLoadUrls.has(url))
  }

  /** How many recorded page-load URLs a session that holds no page loads leaves to the server. */
  pageLoadUrlCount(): number {
    return this.#pageLoadUrls.size
  }

  /** The recording counted from its test's start, so earlier requests (session setup, hooks before it) pass uncounted. */
  startTest(): void {
    this.#counting = true
  }

  /** The recorded response for this call, or undefined to let it reach the server. */
  answer(method: string, url: string): ReplayResponse | undefined {
    if (!this.#counting) {
      return undefined
    }
    const key = keyOf(method, url)
    const call = this.#calls.get(key) ?? 0
    this.#calls.set(key, call + 1)
    return this.#byKey.get(key)?.get(call)
  }
}

// A BiDi string pattern unescapes `\` and refuses an unescaped `(`, `)`, `*`, `{` or `}`.
const PATTERN_SPECIALS = /[\\*(){}]/g

export function addInterceptParams(
  urls: readonly string[]
): AddInterceptParams {
  return {
    phases: ['beforeRequestSent'],
    urlPatterns: urls.map((url) => ({
      type: 'string',
      pattern: url.replace(PATTERN_SPECIALS, '\\$&')
    }))
  }
}

export function provideResponseParams(
  request: string,
  response: ReplayResponse
): ProvideResponseParams {
  return {
    request,
    statusCode: response.status,
    ...(response.statusText ? { reasonPhrase: response.statusText } : {}),
    headers: Object.entries(response.headers).map(([name, value]) => ({
      name,
      value: { type: 'string', value }
    })),
    body: { type: 'string', value: response.body }
  }
}

/** A `network.beforeRequestSent` event's blocked request, or undefined for one no intercept holds. */
export function blockedRequestOf(params: unknown): BlockedRequest | undefined {
  const event = params as {
    isBlocked?: boolean
    intercepts?: string[]
    redirectCount?: number
    request?: { request?: string; method?: string; url?: string }
  }
  if (!event?.isBlocked || !event.request?.request) {
    return undefined
  }
  return {
    request: event.request.request,
    method: event.request.method || 'GET',
    url: event.request.url ?? '',
    intercepts: event.intercepts ?? [],
    rowId: networkRowId(event.request.request, event.redirectCount)
  }
}

/** The preserved run's responses when this process is a replayed rerun; undefined otherwise or when unreachable. */
export async function fetchReplayResponses(
  log: CaptureCallLog,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<ReplayResponse[] | undefined> {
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
    return body.responses
  } catch (err) {
    log(
      'warn',
      `replay: could not read the recorded responses (${errorMessage(err)}); requests go to the server`
    )
    return undefined
  }
}

function answerHeld(
  transport: InterceptTransport,
  responder: ReplayResponder,
  blocked: BlockedRequest,
  log: CaptureCallLog,
  replayed?: ReplayedRequests
): void {
  const unanswered = (err: unknown) =>
    log(
      'warn',
      `replay: ${blocked.method} ${blocked.url} was not answered (${errorMessage(err)})`
    )
  const response = responder.answer(blocked.method, blocked.url)
  if (!response) {
    transport.continueRequest(blocked.request).catch(unanswered)
    return
  }
  // Noted before the answer is sent, so the row it closes is marked whichever socket its events arrive on.
  replayed?.answering(blocked.rowId)
  // A held request must be released either way, so a response the browser refuses goes to the server instead.
  transport
    .provideResponse(provideResponseParams(blocked.request, response))
    .catch((err) => {
      unanswered(err)
      replayed?.refused(blocked.rowId)
      return transport.continueRequest(blocked.request)
    })
    .catch(unanswered)
}

type InterceptState =
  | { kind: 'arming' }
  | { kind: 'armed'; id: string }
  | { kind: 'abandoned'; id?: string }

function release(
  transport: InterceptTransport,
  blocked: BlockedRequest,
  log: CaptureCallLog
): void {
  transport
    .continueRequest(blocked.request)
    .catch((err) =>
      log(
        'warn',
        `replay: ${blocked.method} ${blocked.url} was not released (${errorMessage(err)})`
      )
    )
}

/** An intercept that lands after the ceiling is removed, and what it already holds is let through. */
function abandonLateIntercept(
  adding: Promise<string>,
  early: BlockedRequest[],
  transport: InterceptTransport,
  log: CaptureCallLog,
  onLate: (id: string) => void
): void {
  adding
    .then((late) => {
      onLate(late)
      early
        .splice(0)
        .filter((blocked) => blocked.intercepts.includes(late))
        .forEach((blocked) => release(transport, blocked, log))
      return transport.removeIntercept(late)
    })
    .catch(() => early.splice(0))
}

// Held before the id is known: buffered; held by an abandoned intercept: let through.
function onHeld(
  transport: InterceptTransport,
  responder: ReplayResponder,
  log: CaptureCallLog,
  early: BlockedRequest[],
  current: () => InterceptState,
  replayed?: ReplayedRequests
): (blocked: BlockedRequest) => void {
  return (blocked) => {
    const state = current()
    const ours = state.kind === 'arming' ? undefined : state.id
    if (ours === undefined) {
      early.push(blocked)
    } else if (blocked.intercepts.includes(ours)) {
      if (state.kind === 'armed') {
        answerHeld(transport, responder, blocked, log, replayed)
      } else {
        release(transport, blocked, log)
      }
    }
  }
}

/** Holds each request to a recorded URL and answers it from the recording, or lets it through when none matches. */
export async function armNetworkReplay(
  transport: InterceptTransport,
  responder: ReplayResponder,
  log: CaptureCallLog,
  pageLoads = true,
  /** Where each answered hop is noted, so the session's capture marks its row `replayed`. */
  replayed?: ReplayedRequests
): Promise<boolean> {
  replayed?.clear()
  const urls = responder.urls(pageLoads)
  if (!pageLoads && responder.pageLoadUrlCount() > 0) {
    log(
      'info',
      `replay: ${responder.pageLoadUrlCount()} page-load URL(s) reach the server: ChromeDriver cannot answer a page load held while a click or other WebDriver command waits for it`
    )
  }
  if (urls.length === 0) {
    log('info', 'replay: the preserved run recorded no responses to serve')
    return false
  }
  // Listening before the intercept exists, so a request held before its id is known waits here rather than forever.
  let state: InterceptState = { kind: 'arming' }
  const early: BlockedRequest[] = []
  transport.onBlockedRequest(
    onHeld(transport, responder, log, early, () => state, replayed)
  )
  const adding = transport.addIntercept(addInterceptParams(urls))
  const id = await withTimeout(adding, BIDI_SETUP_TIMEOUT_MS, undefined).catch(
    (err) => {
      log(
        'warn',
        `replay: could not intercept requests (${errorMessage(err)}); requests go to the server`
      )
      return undefined
    }
  )
  if (id === undefined) {
    state = { kind: 'abandoned' }
    abandonLateIntercept(adding, early, transport, log, (late) => {
      state = { kind: 'abandoned', id: late }
    })
    return false
  }
  state = { kind: 'armed', id }
  early
    .splice(0)
    .filter((blocked) => blocked.intercepts.includes(id))
    .forEach((blocked) =>
      answerHeld(transport, responder, blocked, log, replayed)
    )
  log(
    'info',
    `replay: serving ${urls.length} recorded URL(s) from the preserved run`
  )
  return true
}

/** One responder per process, since the backend numbers a suite's calls across tests whichever driver made them. */
export class NetworkReplaySession {
  #responder: Promise<ReplayResponder | undefined> | undefined
  /** Every intercept this process added. An intercept belongs to the browser session, not the connection that added it, so one left behind holds the requests of whatever runs next in that session. */
  #intercepts: { transport: InterceptTransport; id: string }[] = []

  async start(
    transportOf: () => Promise<InterceptTransport | undefined>,
    log: CaptureCallLog,
    /** A session a test opens (a driver built in a hook) arms after its start, so counting begins at once. */
    testRunning = false,
    /** False for a ChromeDriver session (`replaysPageLoads`), whose page loads are never held. */
    pageLoads = true,
    /** The session's capturer's record of answered hops (`SessionCapturerBase.replayedRequests`). */
    replayed?: ReplayedRequests
  ): Promise<ReplayResponder | undefined> {
    this.#responder ??= fetchReplayResponses(log).then((responses) =>
      responses ? new ReplayResponder(responses) : undefined
    )
    const responder = await this.#responder
    if (!responder) {
      return undefined
    }
    if (testRunning) {
      responder.startTest()
    }
    const transport = await withTimeout(
      transportOf(),
      BIDI_SETUP_TIMEOUT_MS,
      undefined
    ).catch((err) => {
      log(
        'warn',
        `replay: no BiDi connection to intercept on (${errorMessage(err)})`
      )
      return undefined
    })
    if (transport) {
      await armNetworkReplay(
        this.#tracked(transport),
        responder,
        log,
        pageLoads,
        replayed
      )
    } else {
      log(
        'warn',
        'replay: this session offers no WebDriver BiDi, so its requests go to the server'
      )
    }
    return responder
  }

  #tracked(transport: InterceptTransport): InterceptTransport {
    return {
      ...transport,
      addIntercept: async (params) => {
        const id = await transport.addIntercept(params)
        this.#intercepts.push({ transport, id })
        return id
      }
    }
  }

  /** Removes every intercept this process added, so a browser session that outlives it (a kept session) serves the next run from the server. */
  async stop(log: CaptureCallLog): Promise<void> {
    const intercepts = this.#intercepts.splice(0)
    await Promise.all(
      intercepts.map(({ transport, id }) =>
        withTimeout(
          transport.removeIntercept(id),
          BIDI_SETUP_TIMEOUT_MS,
          undefined
        ).catch((err) =>
          // An intercept removed already (abandoned late) or a session that has gone needs nothing more.
          log(
            'info',
            `replay: intercept ${id} not removed (${errorMessage(err)})`
          )
        )
      )
    )
  }
}

const processReplay = new NetworkReplaySession()

/** In a replayed rerun, serves the preserved run's responses on this session; the adapter calls `startTest()` at each test's start. */
export function startNetworkReplay(
  transportOf: () => Promise<InterceptTransport | undefined>,
  log: CaptureCallLog,
  testRunning = false,
  pageLoads = true,
  replayed?: ReplayedRequests
): Promise<ReplayResponder | undefined> {
  return processReplay.start(transportOf, log, testRunning, pageLoads, replayed)
}

/** At the end of a replayed run: removes the intercepts it added, which would otherwise outlive the run in a session kept open. */
export function stopNetworkReplay(log: CaptureCallLog): Promise<void> {
  return processReplay.stop(log)
}
