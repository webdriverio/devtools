import {
  headerValue,
  replayBlockedNote,
  replayRequestLabel,
  replaysPageLoads,
  type ReplayReport,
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
import { OrderedReplay, type OrderPage } from './ordered-replay.js'
import { pageLoadTransport } from './page-load-intercept.js'
import { BlockedRequests } from './replay-blocked.js'
import {
  fetchReplayRecording,
  type ReplayRecording
} from './replay-recording.js'
import { ReplayPageGuards } from './replay-page-guards.js'
import { ReplayResponder } from './replay-responder.js'
import type { ReplayedRequests } from './replayed-requests.js'
import { withTimeout } from './with-timeout.js'

export * from './network-replay-bidi.js'
export { BlockedRequests } from './replay-blocked.js'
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
  /** The browser follows a redirect this transport answers a page load with; over BiDi, Firefox leaves the page loading instead. */
  followsRedirects?: true
}

const isRedirect = ({ status, headers }: ReplayResponse) =>
  status >= 300 &&
  status < 400 &&
  headerValue(headers, 'location') !== undefined

/** Answers a held request with `response`, the one its call was recorded with, or lets it through when there is none. */
function answerWith(
  transport: InterceptTransport,
  response: ReplayResponse | undefined,
  blocked: BlockedRequest,
  log: CaptureCallLog,
  replayed?: ReplayedRequests,
  /** The recorded response could not be given, so the request goes to the server instead. */
  onRefused?: (why: string) => void
): Promise<void> {
  const unanswered = (err: unknown) =>
    log(
      'warn',
      `replay: ${blocked.method} ${blocked.url} was not answered (${errorMessage(err)})`
    )
  if (!response) {
    return transport.continueRequest(blocked.request).then(() => {}, unanswered)
  }
  if (
    blocked.navigation &&
    !transport.followsRedirects &&
    isRedirect(response)
  ) {
    onRefused?.('this browser follows no recorded redirect')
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
      onRefused?.('the browser refused its recorded response')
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
  ordered: OrderedReplay | undefined
): string[] {
  const orderedUrls = (ordered?.urls() ?? []).filter(
    (url) => pageLoads || !responder.isPageLoad(url)
  )
  return [...new Set([...responder.urls(pageLoads), ...orderedUrls])]
}

/** Holds each URL by its path; a page load is held whole, and in a session that holds none a path it shares is too,
 *  so no page load is held there. */
export function interceptParams(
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
  onOpen?: (release: () => Promise<void>) => void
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
  { replayed, ordered, onBlocked, onOpen }: ReplayHooks
): (blocked: BlockedRequest) => void {
  return (blocked) => {
    // Picked as the request starts, in start order as the recording numbered its calls, whenever it is released.
    const match = responder.match(
      blocked.method,
      blocked.url,
      blocked.navigation
    )
    if (match.kind === 'unrecorded' && !blocked.navigation) {
      onBlocked?.(replayRequestLabel(blocked.method, blocked.url))
      void failHeld(transport, blocked, log)
      return
    }
    if (match.kind === 'unrecorded') {
      responder.reachedServer(blocked.method, blocked.url)
    }
    if (match.kind === 'recorded' && match.unanswered) {
      // The recorded run never got an answer to it, so it stays open, as it did then, until the run stops.
      onOpen?.(() => failHeld(transport, blocked, log))
      return
    }
    const recorded = match.kind === 'recorded' ? match : undefined
    const fail = () => failHeld(transport, blocked, log)
    const respond = () =>
      answerWith(transport, recorded?.response, blocked, log, replayed, (why) =>
        responder.reachedServer(blocked.method, blocked.url, why)
      )
    const answer = recorded?.failed ? fail : respond
    // The scheduler knows each call by the recorded URL it stands for, as the recording numbered it.
    const url = recorded?.url ?? blocked.url
    if (blocked.navigation || !ordered?.claims(blocked.method, url)) {
      void answer()
      return
    }
    ordered.hold({
      method: blocked.method,
      url,
      ...(url === blocked.url ? {} : { requested: blocked.url }),
      answer,
      fail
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
  onBlocked?: (request: string) => void,
  /** Handed each call left open (one the recorded run never got an answer to), to release when the run stops. */
  onOpen?: (release: () => Promise<void>) => void
): Promise<boolean> {
  replayed?.clear()
  const answer = answerOrHold(transport, responder, log, {
    replayed,
    ordered,
    onBlocked,
    onOpen
  })
  const urls = interceptUrls(responder, pageLoads, ordered)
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

/** Answers a Chrome or Edge session's page loads from the recording, over the browser's DevTools address. */
async function armPageLoads(
  capabilities: unknown,
  responder: ReplayResponder,
  log: CaptureCallLog,
  hooks: ReplayHooks,
  tracked: (transport: InterceptTransport) => InterceptTransport
): Promise<void> {
  const urls = responder.pageLoads()
  if (urls.length === 0) {
    return
  }
  const unreached = (why: string) => {
    responder.notIntercepting(`its page loads were not held: ${why}`)
    log('warn', `replay: page loads go to the server: ${why}`)
  }
  let transport: InterceptTransport | undefined
  try {
    transport = await pageLoadTransport(capabilities, urls)
    if (!transport) {
      unreached('the browser gives no DevTools address')
      return
    }
    transport.onBlockedRequest(answerOrHold(transport, responder, log, hooks))
    const adding = tracked(transport).addIntercept(addInterceptParams(urls))
    if (
      (await withTimeout(adding, BIDI_SETUP_TIMEOUT_MS, undefined)) ===
      undefined
    ) {
      throw new Error('timed out')
    }
    log('info', `replay: holding ${urls.length} recorded page load(s)`)
  } catch (err) {
    // Closed, it lets every page load through that it may hold by now.
    await transport?.removeIntercept('').catch(() => {})
    unreached(
      `the browser's DevTools address did not answer (${errorMessage(err)})`
    )
  }
}

/** One responder per process, since the backend numbers a suite's calls across tests whichever driver made them. */
export class NetworkReplaySession {
  #recording: Promise<ReplayRecording | undefined> | undefined
  #responder: Promise<ReplayResponder | undefined> | undefined
  #ordered: OrderedReplay | undefined
  /** Every intercept this process added. An intercept belongs to the browser session, not the connection that added it, so one left behind holds the requests of whatever runs next in that session. */
  #intercepts: { transport: InterceptTransport; id: string }[] = []
  /** The pages' guard preloads, removed at the end of the run. */
  #guards = new ReplayPageGuards()
  /** The requests the replay kept from the server: refused in the page, or failed at the intercept (`METHOD url`). */
  #blocked = new BlockedRequests()
  /** Calls left open as the recorded run left them, failed when the run stops so none outlives it in a kept session; not
   *  at a test's end, where the page's reaction to the failure (a long poll's retry) would count as blocked in its report. */
  #open: (() => Promise<void>)[] = []

  async start(
    transportOf: () => Promise<InterceptTransport | undefined>,
    log: CaptureCallLog,
    /** A session a test opens (a driver built in a hook) arms after its start, so counting begins at once. */
    testRunning = false,
    /** The session's: ChromeDriver's page loads are held over the browser's DevTools address instead of BiDi. */
    capabilities?: unknown,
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
    const hooks: ReplayHooks = {
      replayed,
      ordered: this.#ordered,
      onBlocked: (request) => this.noteBlocked([request]),
      onOpen: (release) => this.#open.push(release)
    }
    const pageLoads = replaysPageLoads(capabilities)
    if (!pageLoads) {
      await armPageLoads(capabilities, responder, log, hooks, (transport) =>
        this.#tracked(transport)
      )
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
        hooks.replayed,
        hooks.ordered,
        hooks.onBlocked,
        hooks.onOpen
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
   * Before the collector is injected, in a replayed rerun: guards this session's pages against requests the recording
   * does not have, and, when the preserved run recorded its order, readies them to replay in it, so `start` holds the
   * requests it answered until their turn. A no-op outside a replay. Called again for a reloaded session.
   */
  async preparePages(
    page: OrderPage,
    log: CaptureCallLog
  ): Promise<OrderedReplay | undefined> {
    const recording = await this.#recordingOf(log)
    if (!recording) {
      return undefined
    }
    await this.#guards.add(page, recording, log)
    return this.#prepareOrdered(page, recording, log)
  }

  async #prepareOrdered(
    page: OrderPage,
    recording: ReplayRecording,
    log: CaptureCallLog
  ): Promise<OrderedReplay | undefined> {
    const order = recording.order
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

  /** Notes requests the replay kept from the server, as a drain or the intercept reports them. */
  noteBlocked(requests: unknown): void {
    this.#blocked.note(requests)
  }

  /** The requests this run's replay kept from the server so far. */
  get blocked(): readonly string[] {
    return this.#blocked.all
  }

  /** The ordered replay this process runs, once `preparePages` found an order. */
  get ordered(): OrderedReplay | undefined {
    return this.#ordered
  }

  /** Whether this process replays: its recording was found. */
  async replaying(): Promise<boolean> {
    return (await this.#responder) !== undefined
  }

  /** How far the replay followed its recording since the last report; undefined outside a replay. */
  async takeReport(): Promise<ReplayReport | undefined> {
    const responder = await this.#responder
    if (!responder) {
      return undefined
    }
    return {
      ...responder.takeCounts(),
      ...(this.#ordered ? { ordered: this.#ordered.takeReport() } : {}),
      ...this.#blocked.take()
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
    // Failed as the page's unload would fail them, so the next run on a kept session does not inherit them.
    await withTimeout(
      Promise.allSettled(this.#open.splice(0).map((release) => release())),
      BIDI_SETUP_TIMEOUT_MS,
      undefined
    )
    await this.#guards.removeAll(log)
    if (this.#blocked.all.length > 0) {
      log('info', replayBlockedNote(this.#blocked.all))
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
  capabilities?: unknown,
  replayed?: ReplayedRequests
): Promise<ReplayResponder | undefined> {
  return processReplay.start(
    transportOf,
    log,
    testRunning,
    capabilities,
    replayed
  )
}

/** In a replayed rerun: guards the session's pages against requests the recording does not have and, when it
 *  recorded its order, readies them to replay in it (see `NetworkReplaySession.preparePages`). Before the collector's
 *  preload, so the replay's run ahead of it. A no-op outside a replay. */
export function prepareReplayPages(
  page: OrderPage,
  log: CaptureCallLog
): Promise<OrderedReplay | undefined> {
  return processReplay.preparePages(page, log)
}

/** How far the running test followed its recording since the last report (`endReplayedTest`); undefined outside a
 *  replay. */
export function takeReplayReport(): Promise<ReplayReport | undefined> {
  return processReplay.takeReport()
}

/** Whether this process replays a preserved run. */
export function isReplaying(): Promise<boolean> {
  return processReplay.replaying()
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
