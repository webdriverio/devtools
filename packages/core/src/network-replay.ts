import {
  replayGuardOf,
  replayGuardPreload,
  type ReplayResponse
} from '@wdio/devtools-shared'

import {
  BIDI_SETUP_TIMEOUT_MS,
  type CaptureCallLog
} from './capture-call-guard.js'
import { errorMessage } from './error.js'
import {
  addInterceptParams,
  provideResponseParams,
  type AddInterceptParams,
  type BlockedRequest,
  type ProvideResponseParams
} from './network-replay-bidi.js'
import {
  OrderedReplay,
  type OrderedReplayOptions,
  type OrderPage
} from './ordered-replay.js'
import {
  fetchReplayRecording,
  type ReplayRecording
} from './replay-recording.js'
import { ReplayResponder } from './replay-responder.js'
import type { ReplayedRequests } from './replayed-requests.js'
import { withTimeout } from './with-timeout.js'

export * from './network-replay-bidi.js'
export { ReplayResponder } from './replay-responder.js'
export type { ReplayMatch } from './replay-responder.js'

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

/** Answers a held request with `response`, the one its call was recorded with, or lets it through when there is none. */
function answerWith(
  transport: InterceptTransport,
  response: ReplayResponse | undefined,
  blocked: BlockedRequest,
  log: CaptureCallLog,
  replayed?: ReplayedRequests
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

/** Holds each URL by its path; a page load is held whole, and in a session that holds none a path it shares is too,
 *  so no page load is held there. */
function interceptParams(
  responder: ReplayResponder,
  urls: readonly string[],
  pageLoads: boolean
): AddInterceptParams {
  return addInterceptParams(
    urls,
    (url) =>
      responder.isPageLoad(url) ||
      (!pageLoads && responder.sharesPathWithPageLoad(url))
  )
}

/** What an armed replay reports to and defers to (see `armNetworkReplay`). */
interface ReplayHooks {
  replayed?: ReplayedRequests
  ordered?: OrderedReplay
  onBlocked?: (request: string) => void
}

/** The intercept's id, or undefined when BiDi refused it or did not answer within the ceiling. */
function interceptIdWithin(
  adding: Promise<string>,
  log: CaptureCallLog
): Promise<string | undefined> {
  return withTimeout(adding, BIDI_SETUP_TIMEOUT_MS, undefined).catch((err) => {
    log(
      'warn',
      `replay: could not intercept requests (${errorMessage(err)}); requests go to the server`
    )
    return undefined
  })
}

/** Answers each held request from the recording at once, or, in an ordered replay, holds it for its turn; a call the
 *  recording does not have is failed and noted, unless it loads a page. */
function answerOrHold(
  transport: InterceptTransport,
  responder: ReplayResponder,
  log: CaptureCallLog,
  { replayed, ordered, onBlocked }: ReplayHooks
): (blocked: BlockedRequest) => void {
  return (blocked) => {
    // Picked as the request starts, in start order as the recording numbered its calls, whenever it is released.
    const match = responder.match(blocked.method, blocked.url)
    if (match.kind === 'unrecorded' && !blocked.navigation) {
      onBlocked?.(`${blocked.method} ${blocked.url}`)
      void failHeld(transport, blocked, log)
      return
    }
    const recorded = match.kind === 'recorded' ? match : undefined
    const answer = () =>
      answerWith(transport, recorded?.response, blocked, log, replayed)
    // The scheduler knows each call by the recorded URL it stands for, as the recording numbered it.
    const url = recorded?.url ?? blocked.url
    if (blocked.navigation || !ordered?.claims(blocked.method, url)) {
      void answer()
      return
    }
    ordered.hold({
      method: blocked.method,
      url,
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
  ordered?: OrderedReplay,
  /** Told each call the recording does not have, which the replay failed. */
  onBlocked?: (request: string) => void
): Promise<boolean> {
  replayed?.clear()
  const answer = answerOrHold(transport, responder, log, {
    replayed,
    ordered,
    onBlocked
  })
  const urls = interceptUrls(responder, pageLoads, ordered, log)
  if (urls.length === 0) {
    log('info', 'replay: the preserved run recorded no responses to serve')
    return false
  }
  // Listening before the intercept exists, so a request held before its id is known waits here rather than forever.
  let state: InterceptState = { kind: 'arming' }
  const early: BlockedRequest[] = []
  transport.onBlockedRequest(onHeld(answer, transport, log, early, () => state))
  const adding = transport.addIntercept(
    interceptParams(responder, urls, pageLoads)
  )
  const id = await interceptIdWithin(adding, log)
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
    .forEach(answer)
  log(
    'info',
    `replay: serving ${urls.length} recorded URL(s) from the preserved run`
  )
  return true
}

/** Blocked requests a run keeps for its end-of-run note; a page stuck retrying one is listed by its first tries. */
const MAX_BLOCKED = 200

/** One responder per process, since the backend numbers a suite's calls across tests whichever driver made them. */
export class NetworkReplaySession {
  #recording: Promise<ReplayRecording | undefined> | undefined
  #responder: Promise<ReplayResponder | undefined> | undefined
  #ordered: OrderedReplay | undefined
  /** Every intercept this process added. An intercept belongs to the browser session, not the connection that added it, so one left behind holds the requests of whatever runs next in that session. */
  #intercepts: { transport: InterceptTransport; id: string }[] = []
  /** The pages' guard preloads (`replayGuardPreload`), removed at the end of the run. */
  #guards: { page: OrderPage; id: string }[] = []
  /** The requests the replay kept from the server: refused in the page, or failed at the intercept (`METHOD url`). */
  #blocked: string[] = []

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
      recording
        ? new ReplayResponder(recording.responses, recording.requests)
        : undefined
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
        this.#ordered,
        (request) => this.noteBlocked([request])
      )
    } else {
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
    log: CaptureCallLog,
    /** Where a strict replay reports leaving its recording: the adapter sends it to the dashboard. */
    report?: OrderedReplayOptions['report']
  ): Promise<OrderedReplay | undefined> {
    const recording = await this.#recordingOf(log)
    if (recording) {
      await this.#guard(page, recording, log)
    }
    const order = recording?.order
    if (!order) {
      return undefined
    }
    const ordered = (this.#ordered ??= new OrderedReplay(order, log, {
      strict: recording.strict,
      report
    }))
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

  /** Tells this session's pages which requests the recording made, so the page refuses any other fetch or XHR before it
   *  leaves (a ChromeDriver session cannot hold every request at the intercept to decide). */
  async #guard(
    page: OrderPage,
    recording: ReplayRecording,
    log: CaptureCallLog
  ): Promise<void> {
    const guard = replayGuardOf(recording.requests ?? recording.responses)
    try {
      const id = await withTimeout(
        page.addPreloadScript(replayGuardPreload(guard)),
        BIDI_SETUP_TIMEOUT_MS,
        undefined
      )
      if (id !== undefined) {
        this.#guards.push({ page, id })
      }
    } catch (err) {
      log(
        'warn',
        `replay: the page cannot refuse requests the recording does not have (${errorMessage(err)}); they reach the server`
      )
    }
  }

  /** Notes requests the replay kept from the server, as a drain or the intercept reports them. */
  noteBlocked(requests: unknown): void {
    if (!Array.isArray(requests)) {
      return
    }
    for (const request of requests) {
      if (typeof request === 'string' && this.#blocked.length < MAX_BLOCKED) {
        this.#blocked.push(request)
      }
    }
  }

  /** The requests this run's replay kept from the server so far. */
  get blocked(): readonly string[] {
    return this.#blocked
  }

  /** The ordered replay this process runs, once `prepareOrdered` found an order. */
  get ordered(): OrderedReplay | undefined {
    return this.#ordered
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
    await Promise.all(
      this.#guards
        .splice(0)
        .map(({ page, id }) =>
          withTimeout(
            page.removePreloadScript(id),
            BIDI_SETUP_TIMEOUT_MS,
            undefined
          ).catch((err) =>
            log(
              'info',
              `replay: guard preload ${id} not removed (${errorMessage(err)})`
            )
          )
        )
    )
    if (this.#blocked.length > 0) {
      const shown = this.#blocked.slice(0, 10).join(', ')
      const more =
        this.#blocked.length > 10
          ? ` and ${this.#blocked.length - 10} more`
          : ''
      log(
        'info',
        `replay: blocked ${this.#blocked.length} request(s) the recording does not have: ${shown}${more}`
      )
    }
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
  log: CaptureCallLog,
  report?: OrderedReplayOptions['report']
): Promise<OrderedReplay | undefined> {
  return processReplay.prepareOrdered(page, log, report)
}

/** The process's ordered replay, when one is running. */
export function orderedReplay(): OrderedReplay | undefined {
  return processReplay.ordered
}

/** Notes the requests a page's guard refused, from a collector drain (`replayBlocked`). */
export function noteReplayBlocked(requests: unknown): void {
  processReplay.noteBlocked(requests)
}

/** The requests this process's replay kept from the server: refused in the page, or failed at the intercept. */
export function replayBlockedRequests(): readonly string[] {
  return processReplay.blocked
}

/** At the end of a replayed run: removes the intercepts it added, which would otherwise outlive the run in a session kept open. */
export function stopNetworkReplay(log: CaptureCallLog): Promise<void> {
  return processReplay.stop(log)
}
