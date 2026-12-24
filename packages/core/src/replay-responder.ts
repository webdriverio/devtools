import {
  replayPathKey,
  type RecordedRequest,
  type ReplayReport,
  type ReplayResponse
} from '@wdio/devtools-shared'

import { replayRequestKey, withoutFragment } from './replay-request-key.js'

/** One call the preserved run made, and whether a replayed call stands for it yet. */
interface RecordedCall {
  url: string
  /** Its response's: the backend numbers a URL's page loads and calls together. */
  key: string
  occurrence: number
  /** Its place among the page loads, or the calls, to its method and URL. */
  turn: number
  pageLoad: boolean
  taken: boolean
  /** The recorded run never got an answer to it. */
  unanswered?: true
  failed?: true
}

/** How a replay meets one request it holds:
 *  - `uncounted`: made before the test started, which the recording does not count; the server answers it.
 *  - `recorded`: stands for the recorded call at `url` (its own, or, when its URL changes each run, the next call to
 *    its method and path), answered with `response` when the recording kept one; `unanswered` when the recorded run
 *    never got an answer to it, so the replay leaves it open too; `failed` when it failed there, so it fails too.
 *  - `unrecorded`: a call the recording does not have. */
export type ReplayMatch =
  | { kind: 'uncounted' }
  | {
      kind: 'recorded'
      url: string
      response?: ReplayResponse
      unanswered?: true
      failed?: true
    }
  | { kind: 'unrecorded' }

/** The calls the responses stand for, without the request list: a gap in a URL's occurrences is a call the recording
 *  made but kept no body for, so it is still a recorded call. */
function callsOf(
  responses: readonly ReplayResponse[]
): { method: string; url: string; occurrence: number; pageLoad?: boolean }[] {
  const counted = new Map<string, number>()
  return responses.flatMap(({ method, url, occurrence, pageLoad }) => {
    const key = replayRequestKey(method, url)
    const from = counted.get(key) ?? 0
    counted.set(key, Math.max(from, occurrence + 1))
    return Array.from(
      { length: Math.max(0, occurrence + 1 - from) },
      (_, i) => ({
        method,
        url,
        occurrence: from + i,
        pageLoad
      })
    )
  })
}

/** Page loads and calls to one URL are counted apart: a browser can hold the one and not the other. */
const turnKeyOf = (key: string, pageLoad: boolean) =>
  pageLoad ? `page ${key}` : key

/** Picks the recorded call for each request, counting calls per method and URL from the first test's start. */
export class ReplayResponder {
  #responses = new Map<string, Map<number, ReplayResponse>>()
  #byKey = new Map<string, RecordedCall[]>()
  #byPath = new Map<string, RecordedCall[]>()
  #calls = new Map<string, number>()
  #counting = false
  #pageLoadUrls = new Set<string>()
  #pageLoadPaths = new Set<string>()
  /** The URLs to hold, in recorded order: every one with a kept body, every fetch or XHR the recording made, hooks'
   *  and body-less ones included, so a call beyond the recorded ones is failed rather than let through. */
  #urls = new Set<string>()
  /** Since the last report (`takeCounts`): calls answered from the recording, and calls that reached the server. */
  #served = 0
  #unserved: string[] = []
  #withoutCookies: string[] = []
  /** Why a session of this replay intercepts nothing, so its requests reach the server; kept, as that session stays so. */
  #notIntercepted: string | undefined

  constructor(
    responses: readonly ReplayResponse[],
    /** Every request the recording made (`BaselineResponsesResponse.requests`); the responses stand for it when absent. */
    requests?: readonly RecordedRequest[]
  ) {
    // A page's own resources are left alone: held, one can stall a page load a classic command waits on. A page
    // whose body was not kept is held only to be let through, so the report tells that the server answered it.
    const held = [
      ...(requests ?? []).filter((r) => r.call || r.unkept),
      ...responses
    ]
    for (const request of held) {
      this.#urls.add(withoutFragment(request.url))
    }
    for (const request of [...(requests ?? []), ...responses]) {
      if (request.pageLoad) {
        this.#pageLoadUrls.add(withoutFragment(request.url))
        this.#pageLoadPaths.add(replayPathKey('GET', request.url))
      }
    }
    for (const response of responses) {
      const key = replayRequestKey(response.method, response.url)
      const byOccurrence = this.#responses.get(key) ?? new Map()
      byOccurrence.set(response.occurrence, response)
      this.#responses.set(key, byOccurrence)
    }
    const counted = new Map<string, number>()
    const calls = requests
      ? requests
          .filter((request) => !request.beforeTest)
          .map((request) => {
            const key = replayRequestKey(request.method, request.url)
            const occurrence = counted.get(key) ?? 0
            counted.set(key, occurrence + 1)
            return { ...request, occurrence }
          })
      : callsOf(responses)
    const turns = new Map<string, number>()
    for (const call of calls) {
      const key = replayRequestKey(call.method, call.url)
      const pageLoad = Boolean(call.pageLoad)
      const turnKey = turnKeyOf(key, pageLoad)
      const turn = turns.get(turnKey) ?? 0
      turns.set(turnKey, turn + 1)
      const recorded: RecordedCall = {
        url: call.url,
        key,
        occurrence: call.occurrence,
        turn,
        pageLoad,
        taken: false,
        ...('unanswered' in call && call.unanswered
          ? { unanswered: true as const }
          : {}),
        ...('failed' in call && call.failed ? { failed: true as const } : {})
      }
      this.#push(this.#byKey, turnKey, recorded)
      if (!pageLoad) {
        this.#push(this.#byPath, replayPathKey(call.method, call.url), recorded)
      }
    }
  }

  #push(map: Map<string, RecordedCall[]>, key: string, call: RecordedCall) {
    const calls = map.get(key) ?? []
    calls.push(call)
    map.set(key, calls)
  }

  /** The URLs worth intercepting, once each in recorded order; any other request is never held, nor a page load's URL where `pageLoads` is false. */
  urls(pageLoads = true): string[] {
    return [...this.#urls].filter(
      (url) => pageLoads || !this.#pageLoadUrls.has(url)
    )
  }

  /** Whether the recording loaded a page from this URL (body kept or not), which a session that holds no page loads must not intercept. */
  isPageLoad(url: string): boolean {
    return this.#pageLoadUrls.has(withoutFragment(url))
  }

  /** Whether a page was loaded from this URL's path: held by its path, such a page load would be held too. */
  sharesPathWithPageLoad(url: string): boolean {
    return this.#pageLoadPaths.has(replayPathKey('GET', url))
  }

  /** The URLs of the page loads to hold: those the recording kept, and those it did not, to report them. */
  pageLoads(): string[] {
    return this.urls().filter((url) => this.isPageLoad(url))
  }

  /** The recording counted from its test's start, so earlier requests (session setup, hooks before it) pass uncounted. */
  startTest(): void {
    this.#counting = true
  }

  /** The recorded call this request stands for: its own call to this method and URL, else, for a URL that changes
   *  each run, the next untaken call to its method and path. Each recorded call answers one request. A page load
   *  (`navigation`) stands for a page load at its own URL only: never for a fetch, nor for the page of another query. */
  match(method: string, url: string, navigation = false): ReplayMatch {
    if (!this.#counting) {
      return { kind: 'uncounted' }
    }
    const key = turnKeyOf(replayRequestKey(method, url), navigation)
    const call = this.#calls.get(key) ?? 0
    this.#calls.set(key, call + 1)
    const recorded =
      this.#byKey.get(key)?.find((each) => each.turn === call && !each.taken) ??
      (navigation
        ? undefined
        : this.#byPath
            .get(replayPathKey(method, url))
            ?.find((each) => !each.taken))
    if (!recorded) {
      return { kind: 'unrecorded' }
    }
    recorded.taken = true
    if (recorded.unanswered) {
      return { kind: 'recorded', url: recorded.url, unanswered: true }
    }
    if (recorded.failed) {
      this.#served++
      return { kind: 'recorded', url: recorded.url, failed: true }
    }
    const response = this.#responses.get(recorded.key)?.get(recorded.occurrence)
    if (response) {
      this.#served++
      if (response.cookiesWithheld) {
        this.#withoutCookies.push(`${method} ${url}`)
      }
    } else {
      this.#unserved.push(`${method} ${url}`)
    }
    return {
      kind: 'recorded',
      url: recorded.url,
      ...(response ? { response } : {})
    }
  }

  /** A held call reached the server after all: a page load the recording does not have, or one whose recorded
   *  response the browser refused (then `why`, and it no longer counts as served). */
  reachedServer(method: string, url: string, why?: string): void {
    if (why) {
      this.#served--
    }
    this.#unserved.push(`${method} ${url}${why ? ` (${why})` : ''}`)
  }

  /** A session of this replay could not intercept its requests: why, for every report from now on. */
  notIntercepting(why: string): void {
    this.#notIntercepted ??= why
  }

  /** What was served since the last call, for the test's report. */
  takeCounts(): Pick<
    ReplayReport,
    'served' | 'unserved' | 'notIntercepted' | 'withoutCookies'
  > {
    const counts = {
      served: this.#served,
      unserved: this.#unserved,
      ...(this.#notIntercepted ? { notIntercepted: this.#notIntercepted } : {}),
      ...(this.#withoutCookies.length
        ? { withoutCookies: this.#withoutCookies }
        : {})
    }
    this.#withoutCookies = []
    this.#served = 0
    this.#unserved = []
    return counts
  }
}
