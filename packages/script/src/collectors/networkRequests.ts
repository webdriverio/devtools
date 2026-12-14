import { ownRandom, pageNow, wallNow } from '../own-clock.js'
import type { Collector } from './collector.js'
import type { NetworkRequest } from '../../types.js'
import { resourceTimingUrl, shouldIgnoreRequest } from './network-helpers.js'
import type { OrderedCall, OrderRecorder } from './orderRecorder.js'
import { failXhr, PageReplayGuard, reopenXhr } from './replay-guard.js'

/** A Resource Timing entry under a claimed URL that started within this many
 *  ms of the claim is the same request, seen from the other side. */
const CLAIM_TOLERANCE_MS = 1000

/** Claims a long-polling page could accumulate between two drains; the oldest
 *  are the ones whose entries have long since arrived. */
const MAX_CLAIMS = 500

interface Claim {
  url: string
  startTime: number
  /** The patch recorded the call; the entry still to arrive is a second listing. */
  recorded?: boolean
  /** The entry arrived first and waits for the patch to record or drop the call. */
  held?: NetworkRequest
  /** The held entry, listed early; the call's own row replaces it if recorded. */
  surfaced?: NetworkRequest
}

export class NetworkRequestCollector implements Collector<NetworkRequest> {
  #requests: NetworkRequest[] = []
  #pendingRequests = new Map<string, Partial<NetworkRequest>>()
  #pendingXHRRequests = new WeakMap<XMLHttpRequest, Partial<NetworkRequest>>()
  /** Every fetch/XHR this patch has seen start, so the Resource Timing
   *  collector can tell its own entry for the same request apart from a load
   *  nobody else recorded. Survives `clear()`: the entry can arrive after the
   *  drain that took the patched record. A call this patch drops gives the
   *  entry it held back, so the request keeps its one record. */
  #claims: Claim[] = []
  #originalFetch?: typeof fetch
  #originalXhrOpen?: typeof XMLHttpRequest.prototype.open
  #originalXhrSend?: typeof XMLHttpRequest.prototype.send

  /** With `recordOrder`, told of each answer the moment page code gets it. */
  readonly #order: OrderRecorder | undefined
  readonly #guard = new PageReplayGuard()
  /** With `recordOrder`: each sent XHR's identity, until it is done. */
  readonly #xhrOrder = new WeakMap<
    XMLHttpRequest,
    OrderedCall & { method: string }
  >()
  /** Each XHR's method, URL and mode as last opened, which the replay guard checks at send, whether captured or not. */
  readonly #xhrTargets = new WeakMap<
    XMLHttpRequest,
    { method: string; url: string; async: boolean }
  >()
  /** XHRs already watched for DONE, so reusing one adds no second listener. */
  readonly #xhrWatched = new WeakSet<XMLHttpRequest>()

  /** Records an XHR's answer at DONE, from a listener added at `open()`: `readystatechange` fires before `load`,
   *  `error` and `abort`, so the answer is recorded before page handlers added after `open()` see it. */
  #watchXhrDone(xhr: XMLHttpRequest): void {
    if (!this.#order || this.#xhrWatched.has(xhr)) {
      return
    }
    this.#xhrWatched.add(xhr)
    xhr.addEventListener('readystatechange', () => {
      const ordered = this.#xhrOrder.get(xhr)
      if (xhr.readyState !== 4 || !ordered) {
        return
      }
      this.#xhrOrder.delete(xhr)
      // A network failure ends with status 0 and no response URL; a successful file read has status 0 too, but a URL.
      const ok = xhr.status !== 0 || Boolean(xhr.responseURL)
      this.#order?.answered(ordered.method, ordered, ok)
    })
  }

  constructor(order?: OrderRecorder) {
    this.#order = order
    this.#patchFetch()
    this.#patchXHR()
  }

  getArtifacts(): NetworkRequest[] {
    return this.#requests
  }

  clear(): void {
    this.#requests = []
    this.#pendingRequests.clear()
  }

  /** Whether this patch saw a request for `url` start within tolerance of
   *  `startTime`. The entry is taken: either the call is already recorded and
   *  the entry would be its second listing, or the entry is held until the
   *  patch records or drops the call. A page polling one URL matches each
   *  entry to one call. */
  consumeClaim(url: string, startTime: number, entry: NetworkRequest): boolean {
    const claim = this.#nearestClaim(url, startTime)
    if (!claim) {
      return false
    }
    if (claim.recorded) {
      this.#dropClaim(claim)
    } else {
      claim.held = entry
    }
    return true
  }

  #nearestClaim(url: string, startTime: number): Claim | undefined {
    let best: Claim | undefined
    let bestDelta = CLAIM_TOLERANCE_MS
    for (const claim of this.#claims) {
      const delta = Math.abs(claim.startTime - startTime)
      if (claim.url === url && !claim.held && delta <= bestDelta) {
        best = claim
        bestDelta = delta
      }
    }
    return best
  }

  #claim(url: string, startTime: number): Claim {
    const claim = { url: resourceTimingUrl(url), startTime }
    this.#claims.push(claim)
    if (this.#claims.length > MAX_CLAIMS) {
      const dropped = this.#claims.shift()
      if (dropped?.held) {
        this.#requests.push(dropped.held)
        dropped.surfaced = dropped.held
        dropped.held = undefined
      }
    }
    return claim
  }

  /** The call was recorded: an entry already held is its second listing. */
  #settleClaim(claim: Claim, recorded?: NetworkRequest): void {
    if (claim.surfaced) {
      const index = this.#requests.indexOf(claim.surfaced)
      if (index !== -1) {
        this.#requests.splice(index, 1)
      } else if (recorded) {
        // Already drained: the same id makes the dashboard replace that row.
        recorded.id = claim.surfaced.id
      }
      this.#dropClaim(claim)
      return
    }
    if (claim.held) {
      this.#dropClaim(claim)
    } else {
      claim.recorded = true
    }
  }

  /** The call was dropped: an entry already held becomes the request's record. */
  #releaseClaim(claim: Claim): void {
    if (claim.held) {
      this.#requests.push(claim.held)
    }
    this.#dropClaim(claim)
  }

  #dropClaim(claim: Claim): void {
    const index = this.#claims.indexOf(claim)
    if (index !== -1) {
      this.#claims.splice(index, 1)
    }
  }

  #generateId(): string {
    return `${wallNow()}-${ownRandom().toString(36).substr(2, 9)}`
  }

  #extractFetchUrl(input: RequestInfo | URL): string {
    if (typeof input === 'string') {
      return input
    }
    return input instanceof URL ? input.href : input.url
  }

  async #readResponseBody(
    response: Response,
    contentType: string
  ): Promise<string | undefined> {
    try {
      if (
        contentType.includes('application/json') ||
        contentType.includes('text/')
      ) {
        return await response.clone().text()
      }
    } catch {
      /* ignore body read errors */
    }
    return undefined
  }

  /** Whether the response is one this patch records: a content-type-less
   *  response (a 204, a redirect target) is left to Resource Timing. */
  async #recordFetchResponse(
    id: string,
    request: Partial<NetworkRequest>,
    response: Response,
    startTime: number
  ): Promise<NetworkRequest | undefined> {
    const endTime = pageNow()
    const responseHeaders = this.#extractHeaders(response.headers)
    const contentType = responseHeaders['content-type']?.trim()
    if (!contentType || contentType === '-') {
      this.#pendingRequests.delete(id)
      return undefined
    }
    const responseBody = await this.#readResponseBody(response, contentType)
    const row: NetworkRequest = {
      id,
      url: request.url!,
      method: request.method!,
      status: response.status,
      statusText: response.statusText,
      type: 'fetch',
      timestamp: request.timestamp!,
      startTime,
      endTime,
      time: endTime - startTime,
      requestHeaders: request.requestHeaders,
      responseHeaders,
      requestBody: request.requestBody,
      responseBody,
      size: this.#estimateSize(responseBody)
    }
    this.#requests.push(row)
    this.#pendingRequests.delete(id)
    return row
  }

  /** In a replay, the requests the page's guard refused since the last drain (`METHOD url`). */
  takeReplayBlocked(): string[] {
    return this.#guard.takeBlocked()
  }

  #fetchRow(
    id: string,
    url: string,
    method: string,
    startTime: number,
    input: RequestInfo | URL,
    init?: RequestInit
  ): Partial<NetworkRequest> {
    return {
      id,
      url,
      method,
      type: 'fetch',
      timestamp: wallNow(),
      startTime,
      requestHeaders: this.#fetchHeaders(input, init),
      requestBody: init?.body ? String(init.body) : undefined
    }
  }

  #patchFetch() {
    if (typeof window.fetch !== 'function') {
      return
    }
    this.#originalFetch = window.fetch
    const self = this
    window.fetch = async function (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> {
      const url = self.#extractFetchUrl(input)
      const method = self.#fetchMethod(input, init)
      if (self.#guard.refuses(method, url)) {
        throw new TypeError('Failed to fetch')
      }
      if (shouldIgnoreRequest(url)) {
        return self.#originalFetch!.apply(this, [input, init])
      }
      const id = self.#generateId()
      const startTime = pageNow()
      const claim = self.#claim(url, startTime)
      const ordered = self.#order?.callOf(method, url)
      const request = self.#fetchRow(id, url, method, startTime, input, init)
      self.#pendingRequests.set(id, request)
      try {
        const response = await self.#originalFetch!.apply(this, [input, init])
        const recorded = await self.#recordFetchResponse(
          id,
          request,
          response,
          startTime
        )
        if (recorded) {
          self.#settleClaim(claim, recorded)
        } else {
          self.#releaseClaim(claim)
        }
        if (ordered) {
          self.#order?.answered(method, ordered, true)
        }
        return response
      } catch (error) {
        self.#pendingRequests.delete(id)
        self.#releaseClaim(claim)
        if (ordered) {
          self.#order?.answered(method, ordered, false)
        }
        throw error
      }
    }
  }

  #recordXHRResponse(
    xhr: XMLHttpRequest,
    requestData: Partial<NetworkRequest>,
    startTime: number
  ): NetworkRequest | undefined {
    const endTime = pageNow()
    const responseHeaders = this.#extractXHRHeaders(xhr)
    const contentType = responseHeaders['content-type']?.trim()
    if (!contentType || contentType === '-') {
      return undefined
    }
    let responseBody: string | undefined
    try {
      if (
        contentType.includes('application/json') ||
        contentType.includes('text/')
      ) {
        responseBody = xhr.responseText
      }
    } catch {
      /* ignore body read errors */
    }
    const row: NetworkRequest = {
      id: requestData.id!,
      url: requestData.url!,
      method: requestData.method!,
      status: xhr.status,
      statusText: xhr.statusText,
      type: 'xhr',
      timestamp: requestData.timestamp!,
      startTime,
      endTime,
      time: endTime - startTime,
      requestHeaders: requestData.requestHeaders,
      responseHeaders,
      requestBody: requestData.requestBody,
      responseBody,
      size: this.#estimateSize(responseBody)
    }
    this.#requests.push(row)
    return row
  }

  #patchXHROpen(self: this): void {
    XMLHttpRequest.prototype.open = function (
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null
    ) {
      const urlString = typeof url === 'string' ? url : url.href
      reopenXhr(this)
      self.#xhrTargets.set(this, {
        method,
        url: urlString,
        async: async ?? true
      })
      self.#watchXhrDone(this)
      if (!shouldIgnoreRequest(urlString)) {
        self.#pendingXHRRequests.set(this, {
          id: self.#generateId(),
          url: urlString,
          method: method.toUpperCase(),
          type: 'xhr',
          requestHeaders: {}
        })
      }
      return self.#originalXhrOpen!.call(
        this,
        method,
        url as string,
        async ?? true,
        username,
        password
      )
    }
  }

  /** Records one send's response when it loads, and releases its claim either way. */
  #watchXhrSend(
    xhr: XMLHttpRequest,
    requestData: Partial<NetworkRequest>,
    startTime: number,
    claim: Claim
  ): void {
    const listeners: Record<string, () => void> = {}
    // One send's listeners must not outlive it: a page that reuses the
    // object would otherwise record every earlier send on the next load.
    const detach = () => {
      for (const [type, fn] of Object.entries(listeners)) {
        xhr.removeEventListener(type, fn)
      }
    }
    listeners.load = () => {
      detach()
      const row = this.#recordXHRResponse(xhr, requestData, startTime)
      if (row) {
        this.#settleClaim(claim, row)
      } else {
        this.#releaseClaim(claim)
      }
    }
    for (const reason of ['error', 'abort', 'timeout']) {
      listeners[reason] = () => {
        detach()
        this.#releaseClaim(claim)
      }
    }
    for (const [type, fn] of Object.entries(listeners)) {
      xhr.addEventListener(type, fn)
    }
  }

  #patchXHRSend(self: this): void {
    XMLHttpRequest.prototype.send = function (
      body?: Document | XMLHttpRequestBodyInit | null
    ) {
      const target = self.#xhrTargets.get(this)
      if (target && self.#guard.refuses(target.method, target.url)) {
        failXhr(this, target.async, target.url)
        return
      }
      const requestData = self.#pendingXHRRequests.get(this)
      if (!requestData) {
        return self.#originalXhrSend!.call(this, body)
      }
      if (body) {
        requestData.requestBody = String(body)
      }
      // Stamped and claimed at send, not open: the browser starts the request
      // at the send, and a page may open an XHR long before it sends it.
      const startTime = pageNow()
      requestData.timestamp = wallNow()
      requestData.startTime = startTime
      const claim = self.#claim(requestData.url!, startTime)
      if (self.#order) {
        self.#xhrOrder.set(this, {
          method: requestData.method!,
          ...self.#order.callOf(requestData.method!, requestData.url!)
        })
      }
      self.#watchXhrSend(this, requestData, startTime, claim)
      return self.#originalXhrSend!.call(this, body)
    }
  }

  #patchXHR() {
    if (typeof XMLHttpRequest === 'undefined') {
      return
    }
    this.#originalXhrOpen = XMLHttpRequest.prototype.open
    this.#originalXhrSend = XMLHttpRequest.prototype.send
    this.#patchXHROpen(this)
    this.#patchXHRSend(this)
  }

  // A `Request` carries its own method and headers; `init` overrides them, as fetch() does.
  #fetchMethod(input: RequestInfo | URL, init?: RequestInit): string {
    const fromRequest =
      typeof Request !== 'undefined' && input instanceof Request
        ? input.method
        : undefined
    return (init?.method ?? fromRequest ?? 'GET').toUpperCase()
  }

  #fetchHeaders(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Record<string, string> {
    if (init?.headers) {
      return this.#extractHeaders(init.headers)
    }
    return typeof Request !== 'undefined' && input instanceof Request
      ? this.#extractHeaders(input.headers)
      : {}
  }

  #extractHeaders(headers: HeadersInit | Headers): Record<string, string> {
    const result: Record<string, string> = {}

    if (headers instanceof Headers) {
      headers.forEach((value, key) => {
        result[key.toLowerCase()] = value
      })
    } else if (Array.isArray(headers)) {
      headers.forEach(([key, value]) => {
        result[key.toLowerCase()] = value
      })
    } else if (headers) {
      Object.entries(headers).forEach(([key, value]) => {
        result[key.toLowerCase()] = value
      })
    }

    return result
  }

  #extractXHRHeaders(xhr: XMLHttpRequest): Record<string, string> {
    const result: Record<string, string> = {}
    const headersString = xhr.getAllResponseHeaders()

    if (headersString) {
      const headers = headersString.trim().split(/[\r\n]+/)
      headers.forEach((line) => {
        const parts = line.split(': ')
        const key = parts.shift()
        const value = parts.join(': ')
        if (key) {
          result[key.toLowerCase()] = value
        }
      })
    }

    return result
  }

  #estimateSize(body?: string): number {
    if (!body) {
      return 0
    }
    return new Blob([body]).size
  }
}
