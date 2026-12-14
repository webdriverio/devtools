import {
  REPLAY_GUARD_GLOBAL,
  REPLAY_MAX_BLOCKED,
  replayPathKey,
  replayRequestLabel,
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

/** In a replay, refuses a fetch or XHR whose method and path the preserved run never requested, before it leaves the
 *  page, and lists it for the run. Inactive (refuses nothing) outside a replay, where the guard's global is unset. */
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

/** Ends a refused XHR as a network failure does: no request is sent, and the page sees status 0 and an `error`. */
export function failXhr(xhr: XMLHttpRequest): void {
  ownSetTimeout(() => {
    Object.defineProperty(xhr, 'readyState', { configurable: true, value: 4 })
    Object.defineProperty(xhr, 'status', { configurable: true, value: 0 })
    xhr.dispatchEvent(new Event('readystatechange'))
    xhr.dispatchEvent(new ProgressEvent('error'))
    xhr.dispatchEvent(new ProgressEvent('loadend'))
  }, 0)
}
