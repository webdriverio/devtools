import { type ReplayReport, type ReplayResponse } from '@wdio/devtools-shared'

import {
  BIDI_SETUP_TIMEOUT_MS,
  type CaptureCallLog
} from './capture-call-guard.js'
import { errorMessage } from './error.js'
import { networkRowId } from './network-row-id.js'
import { OrderedReplay, type OrderPage } from './ordered-replay.js'
import { replayRequestKey, withoutFragment } from './replay-request-key.js'
import {
  fetchReplayRecording,
  type ReplayRecording
} from './replay-recording.js'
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
  /** A page load or form submit: the command that started it waits for it, so no later turn can release it. */
  navigation?: boolean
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
  /** BiDi `network.failRequest`, where the client has it; an ordered replay fails a request the recorded run saw fail. */
  failRequest?(request: string): Promise<unknown>
}

/** Picks the recorded response for each request, counting calls per method and URL from the first test's start. */
export class ReplayResponder {
  #byKey = new Map<string, Map<number, ReplayResponse>>()
  #calls = new Map<string, number>()
  #counting = false
  #pageLoadUrls = new Set<string>()
  /** Since the last report (`takeCounts`): calls answered from the recording, and calls that reached the server. */
  #served = 0
  #unserved: string[] = []
  /** Why a session of this replay intercepts nothing, so its requests reach the server; kept, as that session stays so. */
  #notIntercepted: string | undefined

  constructor(responses: readonly ReplayResponse[]) {
    for (const response of responses) {
      if (response.pageLoad) {
        this.#pageLoadUrls.add(withoutFragment(response.url))
      }
      const key = replayRequestKey(response.method, response.url)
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

  /** Whether the recording loaded a page from this URL, which a session that holds no page loads must not intercept. */
  isPageLoad(url: string): boolean {
    return this.#pageLoadUrls.has(withoutFragment(url))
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
    const key = replayRequestKey(method, url)
    const call = this.#calls.get(key) ?? 0
    this.#calls.set(key, call + 1)
    const response = this.#byKey.get(key)?.get(call)
    if (response) {
      this.#served++
    } else {
      this.#unserved.push(`${method} ${url}`)
    }
    return response
  }

  /** The browser refused a recorded response it was given, so the call reached the server after all. */
  refused(method: string, url: string): void {
    this.#served--
    this.#unserved.push(
      `${method} ${url} (the browser refused its recorded response)`
    )
  }

  /** A session of this replay could not intercept its requests: why, for every report from now on. */
  notIntercepting(why: string): void {
    this.#notIntercepted ??= why
  }

  /** What was served since the last call, for the test's report. */
  takeCounts(): Pick<ReplayReport, 'served' | 'unserved' | 'notIntercepted'> {
    const counts = {
      served: this.#served,
      unserved: this.#unserved,
      ...(this.#notIntercepted ? { notIntercepted: this.#notIntercepted } : {})
    }
    this.#served = 0
    this.#unserved = []
    return counts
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
    navigation?: string | null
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
    rowId: networkRowId(event.request.request, event.redirectCount),
    ...(event.navigation ? { navigation: true } : {})
  }
}

/** Answers a held request with `response`, the one its call was recorded with, or lets it through when there is none. */
function answerWith(
  transport: InterceptTransport,
  response: ReplayResponse | undefined,
  blocked: BlockedRequest,
  log: CaptureCallLog,
  replayed?: ReplayedRequests,
  /** The browser refused the recorded response, so the request goes to the server instead. */
  onRefused?: () => void
): Promise<void> {
  const unanswered = (err: unknown) =>
    log(
      'warn',
      `replay: ${blocked.method} ${blocked.url} was not answered (${errorMessage(err)})`
    )
  if (!response) {
    return transport.continueRequest(blocked.request).then(() => {}, unanswered)
  }
  // Noted before the answer is sent, so the row it closes is marked whichever socket its events arrive on.
  replayed?.answering(blocked.rowId)
  // A held request must be released either way, so a response the browser refuses goes to the server instead.
  return transport
    .provideResponse(provideResponseParams(blocked.request, response))
    .catch((err) => {
      unanswered(err)
      replayed?.refused(blocked.rowId)
      onRefused?.()
      return transport.continueRequest(blocked.request)
    })
    .then(() => {}, unanswered)
}

/** Fails a held request as the recorded run's failed, or lets it through where the client cannot fail one. */
function failHeld(
  transport: InterceptTransport,
  blocked: BlockedRequest,
  log: CaptureCallLog
): Promise<void> {
  const failing = transport.failRequest
    ? transport.failRequest(blocked.request)
    : transport.continueRequest(blocked.request)
  return failing.then(
    () => {},
    (err) =>
      log(
        'warn',
        `replay: ${blocked.method} ${blocked.url} was not failed (${errorMessage(err)})`
      )
  )
}

/** The URLs to intercept: every recorded response's, and in an ordered replay every URL its order answered or failed
 *  (a failed request has no response to serve, but is held to fail in turn), less page loads a session leaves alone. */
function interceptUrls(
  responder: ReplayResponder,
  pageLoads: boolean,
  ordered: OrderedReplay | undefined,
  log: CaptureCallLog
): string[] {
  if (!pageLoads && responder.pageLoadUrlCount() > 0) {
    log(
      'info',
      `replay: ${responder.pageLoadUrlCount()} page-load URL(s) reach the server: ChromeDriver cannot answer a page load held while a click or other WebDriver command waits for it`
    )
  }
  const orderedUrls = (ordered?.urls() ?? []).filter(
    (url) => pageLoads || !responder.isPageLoad(url)
  )
  return [...new Set([...responder.urls(pageLoads), ...orderedUrls])]
}

/** Answers each held request from the recording at once, or, in an ordered replay, holds it for its turn. */
function answerOrHold(
  transport: InterceptTransport,
  responder: ReplayResponder,
  log: CaptureCallLog,
  replayed?: ReplayedRequests,
  ordered?: OrderedReplay
): (blocked: BlockedRequest) => void {
  return (blocked) => {
    // Picked as the request starts, in start order as the recording numbered its calls, whenever it is released.
    const response = responder.answer(blocked.method, blocked.url)
    const answer = () =>
      answerWith(transport, response, blocked, log, replayed, () =>
        responder.refused(blocked.method, blocked.url)
      )
    if (blocked.navigation || !ordered?.claims(blocked.method, blocked.url)) {
      void answer()
      return
    }
    ordered.hold({
      method: blocked.method,
      url: blocked.url,
      answer,
      fail: () => failHeld(transport, blocked, log)
    })
  }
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
  answer: (blocked: BlockedRequest) => void,
  transport: InterceptTransport,
  log: CaptureCallLog,
  early: BlockedRequest[],
  current: () => InterceptState
): (blocked: BlockedRequest) => void {
  return (blocked) => {
    const state = current()
    const ours = state.kind === 'arming' ? undefined : state.id
    if (ours === undefined) {
      early.push(blocked)
    } else if (blocked.intercepts.includes(ours)) {
      if (state.kind === 'armed') {
        answer(blocked)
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
  replayed?: ReplayedRequests,
  /** In an ordered replay: holds each request the recording answered in order until its turn. */
  ordered?: OrderedReplay
): Promise<boolean> {
  replayed?.clear()
  const answer = answerOrHold(transport, responder, log, replayed, ordered)
  const urls = interceptUrls(responder, pageLoads, ordered, log)
  if (urls.length === 0) {
    log('info', 'replay: the preserved run recorded no responses to serve')
    return false
  }
  // Listening before the intercept exists, so a request held before its id is known waits here rather than forever.
  let state: InterceptState = { kind: 'arming' }
  const early: BlockedRequest[] = []
  transport.onBlockedRequest(onHeld(answer, transport, log, early, () => state))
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
    responder.notIntercepting('the browser did not set up the intercept')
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
    .forEach(answer)
  log(
    'info',
    `replay: serving ${urls.length} recorded URL(s) from the preserved run`
  )
  return true
}

/** One responder per process, since the backend numbers a suite's calls across tests whichever driver made them. */
export class NetworkReplaySession {
  #recording: Promise<ReplayRecording | undefined> | undefined
  #responder: Promise<ReplayResponder | undefined> | undefined
  #ordered: OrderedReplay | undefined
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
    this.#responder ??= this.#recordingOf(log).then((recording) =>
      recording ? new ReplayResponder(recording.responses) : undefined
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
        replayed,
        this.#ordered
      )
    } else {
      responder.notIntercepting('the browser session offers no WebDriver BiDi')
      log(
        'warn',
        'replay: this session offers no WebDriver BiDi, so its requests go to the server'
      )
    }
    return responder
  }

  #recordingOf(log: CaptureCallLog): Promise<ReplayRecording | undefined> {
    this.#recording ??= fetchReplayRecording(log)
    return this.#recording
  }

  /**
   * Before the collector is injected: when the preserved run recorded its order, readies this session's pages to
   * replay in it, so `start` holds the requests it answered until their turn. Called again for a reloaded session.
   */
  async prepareOrdered(
    page: OrderPage,
    log: CaptureCallLog
  ): Promise<OrderedReplay | undefined> {
    const recording = await this.#recordingOf(log)
    const order = recording?.order
    if (!order) {
      return undefined
    }
    const ordered = (this.#ordered ??= new OrderedReplay(order, log))
    if (await ordered.armPage(page)) {
      return ordered
    }
    // Never armed, so nothing is held yet: its requests are answered at once. A reloaded session that fails keeps the
    // replay, which still answers in order what its earlier session holds.
    if (!ordered.armed) {
      this.#ordered = undefined
    }
    return undefined
  }

  /** The ordered replay this process runs, once `prepareOrdered` found an order. */
  get ordered(): OrderedReplay | undefined {
    return this.#ordered
  }

  /** How far the replay followed its recording since the last report; undefined outside a replay. */
  async takeReport(): Promise<ReplayReport | undefined> {
    const responder = await this.#responder
    if (!responder) {
      return undefined
    }
    return {
      ...responder.takeCounts(),
      ...(this.#ordered ? { ordered: this.#ordered.takeReport() } : {})
    }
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
    await this.#ordered?.stop()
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

/** In a replayed rerun of a run that recorded its order: readies the session's pages to replay in it (see
 *  `NetworkReplaySession.prepareOrdered`). Before the collector's preload, so the replay's runs ahead of it. */
export function prepareOrderedReplay(
  page: OrderPage,
  log: CaptureCallLog
): Promise<OrderedReplay | undefined> {
  return processReplay.prepareOrdered(page, log)
}

/** How far the running test followed its recording since the last report (`endReplayedTest`); undefined outside a
 *  replay. */
export function takeReplayReport(): Promise<ReplayReport | undefined> {
  return processReplay.takeReport()
}

/** The process's ordered replay, when one is running. */
export function orderedReplay(): OrderedReplay | undefined {
  return processReplay.ordered
}

/** At the end of a replayed run: removes the intercepts it added, which would otherwise outlive the run in a session kept open. */
export function stopNetworkReplay(log: CaptureCallLog): Promise<void> {
  return processReplay.stop(log)
}
