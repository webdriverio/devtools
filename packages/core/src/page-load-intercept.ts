// Chrome's and Edge's page loads, held over the browser's own DevTools address. ChromeDriver runs a BiDi command only once a
// running classic one returns, and a click that loads a page waits for it, so a page load held over BiDi is never answered.

import { WebSocket } from 'ws'

import { BIDI_SETUP_TIMEOUT_MS } from './capture-call-guard.js'
import type { InterceptTransport } from './network-replay.js'
import type { BlockedRequest } from './network-replay-bidi.js'
import { networkRowId } from './network-row-id.js'

const INTERCEPT_ID = 'page-loads'

interface PausedRequest {
  requestId: string
  request: { url: string; method: string }
  /** The id BiDi names the request by. */
  networkId?: string
  /** Set on a hop a redirect led to. */
  redirectedRequestId?: string
}

/** Where a Chrome or Edge session's browser answers DevTools commands: a grid's own address for it (`se:cdp`), else its debugger's; undefined for any other browser. */
export function debuggerAddressOf(capabilities: unknown): string | undefined {
  const caps = (capabilities ?? {}) as Record<string, unknown> &
    Record<
      'goog:chromeOptions' | 'ms:edgeOptions',
      { debuggerAddress?: unknown } | undefined
    >
  const grid = caps['se:cdp']
  // A grid that answers both on one socket speaks BiDi there.
  if (typeof grid === 'string' && grid && grid !== caps.webSocketUrl) {
    return grid
  }
  const address = (caps['goog:chromeOptions'] ?? caps['ms:edgeOptions'])
    ?.debuggerAddress
  return typeof address === 'string' && address ? address : undefined
}

/** One DevTools connection to the browser itself, which every tab's requests pass. */
class BrowserConnection {
  readonly #socket: WebSocket
  readonly #waiting = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (err: Error) => void }
  >()
  #lastId = 0
  onPaused: (paused: PausedRequest) => void = () => {}

  constructor(socket: WebSocket) {
    this.#socket = socket
    socket.on('message', (raw) => this.#receive(String(raw)))
    socket.on('close', () => {
      this.#waiting.forEach(({ reject }) =>
        reject(new Error('the browser closed its DevTools connection'))
      )
      this.#waiting.clear()
    })
    socket.on('error', () => {})
  }

  static async open(address: string): Promise<BrowserConnection> {
    const socket = new WebSocket(await socketUrlOf(address), {
      perMessageDeflate: false,
      handshakeTimeout: BIDI_SETUP_TIMEOUT_MS
    })
    await new Promise((resolve, reject) =>
      socket.once('open', resolve).once('error', reject)
    )
    return new BrowserConnection(socket)
  }

  send(method: string, params: object = {}): Promise<unknown> {
    const id = ++this.#lastId
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject })
      this.#socket.send(JSON.stringify({ id, method, params }), (err) => {
        if (err) {
          this.#waiting.delete(id)
          reject(err)
        }
      })
    })
  }

  close(): void {
    this.#socket.close()
  }

  #receive(raw: string): void {
    const message = JSON.parse(raw) as {
      id?: number
      result?: unknown
      error?: { message: string }
      method?: string
      params?: unknown
    }
    if (message.method === 'Fetch.requestPaused') {
      this.onPaused(message.params as PausedRequest)
      return
    }
    const waiting =
      message.id === undefined ? undefined : this.#waiting.get(message.id)
    if (!waiting) {
      return
    }
    this.#waiting.delete(message.id!)
    if (message.error) {
      waiting.reject(new Error(message.error.message))
    } else {
      waiting.resolve(message.result)
    }
  }
}

async function socketUrlOf(address: string): Promise<string> {
  if (/^wss?:/.test(address)) {
    return address
  }
  const signal = AbortSignal.timeout(BIDI_SETUP_TIMEOUT_MS)
  const version = (await (
    await fetch(`http://${address}/json/version`, { signal })
  ).json()) as { webSocketDebuggerUrl: string }
  return version.webSocketDebuggerUrl
}

/** A DevTools URL pattern for exactly `url`. */
const exactly = (url: string) => url.replace(/[*?\\]/g, '\\$&')

/** The replay transport for a Chrome or Edge session's page loads, which holds the documents at `urls` and nothing else; undefined for any other browser. Closing it lets every page load through again. */
export async function pageLoadTransport(
  capabilities: unknown,
  urls: readonly string[]
): Promise<InterceptTransport | undefined> {
  const address = debuggerAddressOf(capabilities)
  if (!address) {
    return undefined
  }
  const browser = await BrowserConnection.open(address)
  /** How many redirects led to each request, which BiDi counts into the request's row. */
  const hops = new Map<string, number>()
  return {
    followsRedirects: true,
    async addIntercept() {
      await browser.send('Fetch.enable', {
        patterns: urls.map((url) => ({
          urlPattern: exactly(url),
          resourceType: 'Document',
          requestStage: 'Request'
        }))
      })
      return INTERCEPT_ID
    },
    async removeIntercept() {
      browser.close()
    },
    onBlockedRequest(listener) {
      browser.onPaused = (paused) => listener(blockedPageLoad(paused, hops))
    },
    provideResponse: ({ request, statusCode, reasonPhrase, headers, body }) =>
      browser.send('Fetch.fulfillRequest', {
        requestId: request,
        responseCode: statusCode,
        ...(reasonPhrase ? { responsePhrase: reasonPhrase } : {}),
        responseHeaders: headers.map(({ name, value }) => ({
          name,
          value: value.value
        })),
        body: Buffer.from(body.value).toString('base64')
      }),
    continueRequest: (request) =>
      browser.send('Fetch.continueRequest', { requestId: request }),
    failRequest: (request) =>
      browser.send('Fetch.failRequest', {
        requestId: request,
        errorReason: 'Failed'
      })
  }
}

function blockedPageLoad(
  { requestId, request, networkId, redirectedRequestId }: PausedRequest,
  hops: Map<string, number>
): BlockedRequest {
  const id = networkId ?? requestId
  const hop = redirectedRequestId ? (hops.get(id) ?? 0) + 1 : 0
  hops.set(id, hop)
  return {
    request: requestId,
    method: request.method,
    url: request.url,
    intercepts: [INTERCEPT_ID],
    rowId: networkRowId(id, hop),
    navigation: true
  }
}
