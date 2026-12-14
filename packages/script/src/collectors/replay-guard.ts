import {
  REPLAY_GUARD_GLOBAL,
  REPLAY_MAX_BLOCKED,
  replayPathKey,
  replayRequestLabel,
  replayUrlParts,
  type ReplayGuard
} from '@wdio/devtools-shared'

import { ownSetTimeout } from '../own-clock.js'

function absoluteUrl(url: string): string {
  try {
    return new URL(url, document.baseURI).href
  } catch {
    return url
  }
}

/** In a replay, refuses an http(s) fetch or XHR whose method and path the preserved run never requested, before it
 *  leaves the page, and lists it for the run. Inactive (refuses nothing) outside a replay, where the guard's global is
 *  unset. It runs before the capture's noise filters: a request the capture leaves out still reaches the server. */
export class PageReplayGuard {
  #known: { guard: ReplayGuard; paths: Set<string> } | undefined
  #blocked: string[] = []

  refuses(method: string, url: string): boolean {
    // The guard is a global the replay's preload sets, which the window's own type does not declare.
    const guard = (window as unknown as Record<string, unknown>)[
      REPLAY_GUARD_GLOBAL
    ] as ReplayGuard | undefined
    if (!guard || !Array.isArray(guard.paths)) {
      return false
    }
    if (this.#known?.guard !== guard) {
      this.#known = { guard, paths: new Set(guard.paths) }
    }
    const absolute = absoluteUrl(url)
    // A data:, blob: or other local URL never reaches a server.
    if (!replayUrlParts(absolute)) {
      return false
    }
    if (this.#known.paths.has(replayPathKey(method, absolute))) {
      return false
    }
    if (this.#blocked.length < REPLAY_MAX_BLOCKED) {
      this.#blocked.push(replayRequestLabel(method, absolute))
    }
    return true
  }

  /** The requests refused since the last call. */
  takeBlocked(): string[] {
    return this.#blocked.splice(0)
  }
}

/** Each refused XHR's pending failure, so reopening the object cancels it. */
const failing = new WeakMap<XMLHttpRequest, object>()

/** A refused XHR's state once it failed, as a network failure leaves it: done, with status 0. */
function markFailed(xhr: XMLHttpRequest): void {
  Object.defineProperty(xhr, 'readyState', { configurable: true, value: 4 })
  Object.defineProperty(xhr, 'status', { configurable: true, value: 0 })
}

/** Ends a refused XHR as a network failure does: no request is sent. An asynchronous one later reads status 0 and
 *  fires `error`; a synchronous one is done when `send()` throws a `NetworkError`, as a browser's does. */
export function failXhr(
  xhr: XMLHttpRequest,
  async: boolean,
  url: string
): void {
  if (!async) {
    markFailed(xhr)
    throw new DOMException(
      `Failed to execute 'send' on 'XMLHttpRequest': Failed to load '${url}'.`,
      'NetworkError'
    )
  }
  const failure = {}
  failing.set(xhr, failure)
  ownSetTimeout(() => {
    if (failing.get(xhr) !== failure) {
      return
    }
    markFailed(xhr)
    xhr.dispatchEvent(new Event('readystatechange'))
    xhr.dispatchEvent(new ProgressEvent('error'))
    xhr.dispatchEvent(new ProgressEvent('loadend'))
  }, 0)
}

/** Undoes a refused send when the page opens the object again: its queued failure is dropped, and its state reads
 *  from the browser's own properties once more. */
export function reopenXhr(xhr: XMLHttpRequest): void {
  failing.delete(xhr)
  Reflect.deleteProperty(xhr, 'readyState')
  Reflect.deleteProperty(xhr, 'status')
}
