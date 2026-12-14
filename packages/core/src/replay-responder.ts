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
  key: string
  occurrence: number
  taken: boolean
  /** The recorded run never got an answer to it. */
  unanswered?: true
}

/** How a replay meets one request it holds:
 *  - `uncounted`: made before the test started, which the recording does not count; the server answers it.
 *  - `recorded`: stands for the recorded call at `url` (its own, or, when its URL changes each run, the next call to
 *    its method and path), answered with `response` when the recording kept one; `unanswered` when the recorded run
 *    never got an answer to it, so the replay leaves it open too.
 *  - `unrecorded`: a call the recording does not have. */
export type ReplayMatch =
  | { kind: 'uncounted' }
  | {
      kind: 'recorded'
      url: string
      response?: ReplayResponse
      unanswered?: true
    }
  | { kind: 'unrecorded' }

/** The calls the responses stand for, without the request list: a gap in a URL's occurrences is a call the recording
 *  made but kept no body for, so it is still a recorded call. */
function callsOf(
  responses: readonly ReplayResponse[]
): { method: string; url: string; occurrence: number }[] {
  const counted = new Map<string, number>()
  return responses.flatMap(({ method, url, occurrence }) => {
    const key = replayRequestKey(method, url)
    const from = counted.get(key) ?? 0
    counted.set(key, Math.max(from, occurrence + 1))
    return Array.from(
      { length: Math.max(0, occurrence + 1 - from) },
      (_, i) => ({
        method,
        url,
        occurrence: from + i
      })
    )
  })
}

/** Picks the recorded call for each request, counting calls per method and URL from the first test's start. */
export class ReplayResponder {
  #responses = new Map<string, Map<number, ReplayResponse>>()
  #byKey = new Map<string, RecordedCall[]>()
  #byPath = new Map<string, RecordedCall[]>()
  #calls = new Map<string, number>()
  #counting = false
  #pageLoadUrls = new Set<string>()
  #pageLoadPaths = new Set<string>()
  /** The URLs to hold, in recorded order: every one with a kept body, and every fetch or XHR the recording made, hooks'
   *  and body-less ones included, so a call beyond the recorded ones is failed rather than let through. */
  #urls = new Set<string>()
  /** Since the last report (`takeCounts`): calls answered from the recording, and calls that reached the server. */
  #served = 0
  #unserved: string[] = []
  /** Why a session of this replay intercepts nothing, so its requests reach the server; kept, as that session stays so. */
  #notIntercepted: string | undefined

  constructor(
    responses: readonly ReplayResponse[],
    /** Every request the recording made (`BaselineResponsesResponse.requests`); the responses stand for it when absent. */
    requests?: readonly RecordedRequest[]
  ) {
    // A page's own resources are left alone: held, one can stall a page load a classic command waits on.
    const held = [...(requests ?? []).filter((r) => r.call), ...responses]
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
    for (const call of calls) {
      const recorded: RecordedCall = {
        url: call.url,
        key: replayRequestKey(call.method, call.url),
        occurrence: call.occurrence,
        taken: false,
        ...('unanswered' in call && call.unanswered
          ? { unanswered: true as const }
          : {})
      }
      this.#push(this.#byKey, recorded.key, recorded)
      this.#push(this.#byPath, replayPathKey(call.method, call.url), recorded)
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

  /** How many recorded page-load URLs a session that holds no page loads leaves to the server. */
  pageLoadUrlCount(): number {
    return this.#pageLoadUrls.size
  }

  /** The recording counted from its test's start, so earlier requests (session setup, hooks before it) pass uncounted. */
  startTest(): void {
    this.#counting = true
  }

  /** The recorded call this request stands for: its own call to this method and URL, else, for a URL that changes
   *  each run, the next untaken call to its method and path. Each recorded call answers one request. */
  match(method: string, url: string): ReplayMatch {
    if (!this.#counting) {
      return { kind: 'uncounted' }
    }
    const key = replayRequestKey(method, url)
    const call = this.#calls.get(key) ?? 0
    this.#calls.set(key, call + 1)
    const recorded =
      this.#byKey
        .get(key)
        ?.find((each) => each.occurrence === call && !each.taken) ??
      this.#byPath.get(replayPathKey(method, url))?.find((each) => !each.taken)
    if (!recorded) {
      return { kind: 'unrecorded' }
    }
    recorded.taken = true
    if (recorded.unanswered) {
      return { kind: 'recorded', url: recorded.url, unanswered: true }
    }
    const response = this.#responses.get(recorded.key)?.get(recorded.occurrence)
    if (response) {
      this.#served++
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
