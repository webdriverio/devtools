/** @vitest-environment happy-dom */
import { NETWORK_CAPTURE_SOURCE } from '@wdio/devtools-shared'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NetworkRequestCollector } from '../src/collectors/networkRequests.js'
import type { NetworkRequest } from '../types.js'

// happy-dom doesn't ship a Blob with reliable .size in some versions —
// fall back to a stub that returns the byte length so #estimateSize works
// without depending on the polyfill flavor we land on.
if (typeof globalThis.Blob === 'undefined') {
  ;(globalThis as unknown as { Blob: unknown }).Blob = class {
    size: number
    constructor(parts: BlobPart[]) {
      this.size = parts.reduce(
        (n, p) => n + (typeof p === 'string' ? p.length : 0),
        0
      )
    }
  }
}

let collector: NetworkRequestCollector
const realFetch = window.fetch
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  // Patch fetch BEFORE constructing the collector so the collector wraps
  // OUR mock and we can drive captures deterministically without real I/O.
  fetchMock = vi.fn()
  window.fetch = fetchMock as unknown as typeof fetch
  collector = new NetworkRequestCollector()
})

afterEach(() => {
  collector.clear()
  window.fetch = realFetch
})

describe('NetworkRequestCollector — lifecycle', () => {
  it('starts empty and clear() resets the buffer', () => {
    expect(collector.getArtifacts()).toEqual([])
    collector.clear()
    expect(collector.getArtifacts()).toEqual([])
    // Reference is stable across reads (callers can hold the array ref)
    expect(collector.getArtifacts()).toBe(collector.getArtifacts())
  })
})

describe('NetworkRequestCollector — fetch capture', () => {
  it('captures a successful JSON response with headers, body, timing, size', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('{"hello":"world"}', {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' }
      })
    )

    await window.fetch('https://api.example.com/data', {
      method: 'POST',
      headers: { 'x-trace': 'abc' },
      body: JSON.stringify({ q: 1 })
    })

    const artifacts = collector.getArtifacts()
    expect(artifacts).toHaveLength(1)
    const req = artifacts[0]
    expect(req).toMatchObject({
      url: 'https://api.example.com/data',
      method: 'POST',
      type: 'fetch',
      status: 200,
      statusText: 'OK',
      requestBody: JSON.stringify({ q: 1 }),
      responseBody: '{"hello":"world"}'
    })
    expect(req.requestHeaders).toMatchObject({ 'x-trace': 'abc' })
    expect(req.responseHeaders).toMatchObject({
      'content-type': 'application/json'
    })
    expect(req.startTime).toBeTypeOf('number')
    expect(req.endTime).toBeTypeOf('number')
    expect(req.time).toBeGreaterThanOrEqual(0)
  })

  it('skips internal protocols (data:, blob:, chrome:, about:, ws:)', async () => {
    const internal = [
      'data:text/plain,hello',
      'blob:https://example.com/abc',
      'chrome://settings',
      'chrome-extension://abc/page',
      'chrome-native://newtab/',
      'chrome-untrusted://new-tab-page/',
      'devtools://devtools/bundled/inspector.html',
      'about:blank',
      'ws://example.com',
      'wss://example.com'
    ]
    for (const url of internal) {
      fetchMock.mockResolvedValueOnce(new Response(''))
      await window.fetch(url)
    }
    // Every call passed through to the original mock but NONE got captured
    expect(collector.getArtifacts()).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(internal.length)
  })

  it('keeps a relative path that merely begins like a scheme name', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('{}', { headers: { 'content-type': 'application/json' } })
    )
    await window.fetch('chrome-stuff/data.json')
    fetchMock.mockResolvedValueOnce(
      new Response('{}', { headers: { 'content-type': 'application/json' } })
    )
    await window.fetch('chrome-dashboard/export?from=10:00')
    expect(collector.getArtifacts()).toHaveLength(2)
  })

  it('skips noise URLs (/favicon.ico, /.well-known/...)', async () => {
    fetchMock.mockResolvedValue(new Response(''))
    await window.fetch('https://example.com/favicon.ico')
    await window.fetch('https://example.com/.well-known/something')
    expect(collector.getArtifacts()).toEqual([])
  })

  it('extracts the URL from URL objects (URL.href, not toString)', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('{"ok":1}', {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )
    await window.fetch(new URL('https://example.com/x'))
    expect(collector.getArtifacts()[0].url).toBe('https://example.com/x')
  })

  // Known limitation: the collector reads `init?.method` only — when a
  // Request object is passed as the first arg with its own method, the
  // collector reports 'GET' (the default) because it doesn't inspect
  // Request.method. Pin the behavior here so a future change is intentional.
  it('reports GET for Request-object inputs with a non-GET Request.method (known limitation)', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('{"ok":2}', {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )
    await window.fetch(new Request('https://example.com/y', { method: 'PUT' }))
    const captured = collector.getArtifacts()[0]
    expect(captured.url).toBe('https://example.com/y')
    expect(captured.method).toBe('GET') // not 'PUT' — see comment above
  })

  it('does not capture an entry when the underlying fetch rejects, and re-throws', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'))
    await expect(window.fetch('https://example.com/will-fail')).rejects.toThrow(
      'network down'
    )
    expect(collector.getArtifacts()).toEqual([])
  })

  it('records each send of a reused XMLHttpRequest once', () => {
    const xhr = new XMLHttpRequest()
    Object.defineProperty(xhr, 'status', { value: 200, configurable: true })
    Object.defineProperty(xhr, 'getAllResponseHeaders', {
      value: () => 'content-type: text/plain\r\n',
      configurable: true
    })
    Object.defineProperty(xhr, 'responseText', {
      value: 'ok',
      configurable: true
    })
    for (const path of ['/first', '/second']) {
      xhr.open('GET', `https://api.example.com${path}`)
      xhr.send()
      xhr.dispatchEvent(new Event('load'))
    }
    expect(collector.getArtifacts().map((r) => r.url)).toEqual([
      'https://api.example.com/first',
      'https://api.example.com/second'
    ])
  })

  it('extracts headers from all three accepted shapes (Headers, Array, plain object) and lowercases keys', async () => {
    // Headers instance
    fetchMock.mockResolvedValueOnce(
      new Response('a', {
        status: 200,
        headers: { 'content-type': 'text/plain' }
      })
    )
    await window.fetch('https://example.com/h1', {
      headers: new Headers({ 'X-One': '1' })
    })
    // [[k,v]] tuple array
    fetchMock.mockResolvedValueOnce(
      new Response('b', {
        status: 200,
        headers: { 'content-type': 'text/plain' }
      })
    )
    await window.fetch('https://example.com/h2', {
      headers: [['X-Two', '2']]
    })
    // Plain object
    fetchMock.mockResolvedValueOnce(
      new Response('c', {
        status: 200,
        headers: { 'content-type': 'text/plain' }
      })
    )
    await window.fetch('https://example.com/h3', {
      headers: { 'X-Three': '3' }
    })

    const reqs = collector.getArtifacts()
    expect(reqs[0].requestHeaders).toMatchObject({ 'x-one': '1' })
    expect(reqs[1].requestHeaders).toMatchObject({ 'x-two': '2' })
    expect(reqs[2].requestHeaders).toMatchObject({ 'x-three': '3' })
  })
})

describe('NetworkRequestCollector — XHR capture', () => {
  it('captures a successful JSON XHR (status + body + content-type filter passes)', async () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'https://api.example.com/xhr')

    // Patch the just-opened xhr to fake a successful JSON response without
    // hitting the network. happy-dom doesn't deliver `load` for a never-sent
    // request, so we wire up the response shape manually + fire the event.
    Object.defineProperty(xhr, 'status', { value: 200, configurable: true })
    Object.defineProperty(xhr, 'statusText', {
      value: 'OK',
      configurable: true
    })
    Object.defineProperty(xhr, 'responseText', {
      value: '{"id":42}',
      configurable: true
    })
    Object.defineProperty(xhr, 'getAllResponseHeaders', {
      value: () => 'content-type: application/json\r\nx-rate-limit: 99\r\n',
      configurable: true
    })

    xhr.send()
    xhr.dispatchEvent(new Event('load'))

    const reqs = collector.getArtifacts()
    expect(reqs).toHaveLength(1)
    expect(reqs[0]).toMatchObject({
      url: 'https://api.example.com/xhr',
      method: 'GET',
      type: 'xhr',
      status: 200,
      statusText: 'OK',
      responseBody: '{"id":42}'
    })
    expect(reqs[0].responseHeaders).toMatchObject({
      'content-type': 'application/json',
      'x-rate-limit': '99'
    })
  })

  it('stamps an XHR at send, which the page may call long after open', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'https://api.example.com/later')
    Object.defineProperty(xhr, 'status', { value: 200, configurable: true })
    Object.defineProperty(xhr, 'responseText', {
      value: '{}',
      configurable: true
    })
    Object.defineProperty(xhr, 'getAllResponseHeaders', {
      value: () => 'content-type: application/json\r\n',
      configurable: true
    })
    now.mockReturnValue(3_000)
    xhr.send()
    xhr.dispatchEvent(new Event('load'))
    now.mockRestore()

    expect(collector.getArtifacts()[0]?.timestamp).toBe(3_000)
  })

  it('skips ignored URLs in XHR open (does not record)', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'data:text/plain,hello')
    // The send + load aren't even needed — `open` was filtered, nothing in
    // the pending map, nothing to record on load.
    expect(collector.getArtifacts()).toEqual([])
  })

  it('captures request body for XHR POST + lowercases response headers', async () => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', 'https://api.example.com/submit')
    Object.defineProperty(xhr, 'status', { value: 201, configurable: true })
    Object.defineProperty(xhr, 'statusText', {
      value: 'Created',
      configurable: true
    })
    Object.defineProperty(xhr, 'responseText', {
      value: 'OK',
      configurable: true
    })
    Object.defineProperty(xhr, 'getAllResponseHeaders', {
      value: () => 'Content-Type: text/plain\r\n',
      configurable: true
    })

    xhr.send('payload-data')
    xhr.dispatchEvent(new Event('load'))

    const req = collector.getArtifacts()[0]
    expect(req.requestBody).toBe('payload-data')
    // Header key was uppercase "Content-Type" on the wire; the parser
    // lowercases for consistency with the fetch path.
    expect(req.responseHeaders).toHaveProperty('content-type', 'text/plain')
  })
})

/** The Resource Timing collector asks about each fetch/XHR entry it sees; a
 *  claim is what lets it tell the patch's own request from one nobody else
 *  recorded. Resource Timing clocks from `performance.now()` too. */
describe('NetworkRequestCollector: claims for the Resource Timing collector', () => {
  const jsonResponse = () =>
    new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })

  /** The buffer's own row for a load, as the Resource Timing collector offers it. */
  const entryFor = (url: string, startTime: number): NetworkRequest => ({
    id: `rt-${url}`,
    url,
    method: '',
    type: 'fetch',
    timestamp: Date.now(),
    startTime,
    source: NETWORK_CAPTURE_SOURCE.RESOURCE_TIMING
  })
  const consume = (url: string, startTime: number) =>
    collector.consumeClaim(url, startTime, entryFor(url, startTime))

  it('claims a fetch at its start, under the absolute URL the buffer names', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse())
    const before = performance.now()
    await window.fetch('/api/me#section')

    const expected = new URL('/api/me', document.baseURI).href
    expect(consume(expected, before)).toBe(true)
  })

  it('spends a claim once, so a polled URL matches one entry per call', async () => {
    fetchMock.mockResolvedValue(jsonResponse())
    await window.fetch('https://api.example.com/poll')
    await window.fetch('https://api.example.com/poll')

    const now = performance.now()
    expect(consume('https://api.example.com/poll', now)).toBe(true)
    expect(consume('https://api.example.com/poll', now)).toBe(true)
    expect(consume('https://api.example.com/poll', now)).toBe(false)
  })

  it('does not match an entry outside the tolerance or under another URL', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse())
    await window.fetch('https://api.example.com/a')

    const now = performance.now()
    expect(consume('https://api.example.com/b', now)).toBe(false)
    expect(consume('https://api.example.com/a', now + 5000)).toBe(false)
    expect(consume('https://api.example.com/a', now)).toBe(true)
  })

  it('releases the claim of a fetch it does not record, so the entry stays', async () => {
    // A 204 carries no content-type, and the patch records nothing for it;
    // the buffer's entry is then the request's only record.
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await window.fetch('https://api.example.com/save')

    expect(collector.getArtifacts()).toEqual([])
    expect(consume('https://api.example.com/save', performance.now())).toBe(
      false
    )
  })

  it('releases the claim of a fetch that rejected', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(window.fetch('https://api.example.com/down')).rejects.toThrow()

    expect(consume('https://api.example.com/down', performance.now())).toBe(
      false
    )
  })

  it('lists a request once when its call finishes after its claim left the window', async () => {
    let answer!: (response: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (answer = r)))
    const call = window.fetch('https://api.example.com/oldest')
    expect(consume('https://api.example.com/oldest', performance.now())).toBe(
      true
    )
    fetchMock.mockReturnValue(new Promise<Response>(() => {}))
    for (let i = 0; i < 500; i++) {
      void window.fetch(`https://api.example.com/poll-${i}`)
    }
    expect(collector.getArtifacts()).toHaveLength(1)
    answer(jsonResponse())
    await call
    expect(collector.getArtifacts().map((r) => [r.url, r.source])).toEqual([
      ['https://api.example.com/oldest', undefined]
    ])
  })

  it('reuses the surfaced row id when that row was already drained', async () => {
    let answer!: (response: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (answer = r)))
    const call = window.fetch('https://api.example.com/oldest')
    consume('https://api.example.com/oldest', performance.now())
    fetchMock.mockReturnValue(new Promise<Response>(() => {}))
    for (let i = 0; i < 500; i++) {
      void window.fetch(`https://api.example.com/poll-${i}`)
    }
    const surfacedId = collector.getArtifacts()[0].id
    collector.clear()
    answer(jsonResponse())
    await call
    expect(collector.getArtifacts().map((r) => r.id)).toEqual([surfacedId])
  })

  it('surfaces the entry a claim holds when the claim is pushed out of the window', async () => {
    fetchMock.mockReturnValue(new Promise<Response>(() => {}))
    void window.fetch('https://api.example.com/oldest')
    expect(consume('https://api.example.com/oldest', performance.now())).toBe(
      true
    )
    for (let i = 0; i < 500; i++) {
      void window.fetch(`https://api.example.com/poll-${i}`)
    }
    expect(collector.getArtifacts()).toEqual([
      expect.objectContaining({
        url: 'https://api.example.com/oldest',
        source: NETWORK_CAPTURE_SOURCE.RESOURCE_TIMING
      })
    ])
  })

  it('claims an XHR when it is sent, and releases it on error', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'https://api.example.com/xhr')
    expect(consume('https://api.example.com/xhr', performance.now())).toBe(
      false
    )

    xhr.send()
    const failing = new XMLHttpRequest()
    failing.open('GET', 'https://api.example.com/xhr-down')
    failing.send()
    failing.dispatchEvent(new Event('error'))

    const now = performance.now()
    expect(consume('https://api.example.com/xhr', now)).toBe(true)
    expect(consume('https://api.example.com/xhr-down', now)).toBe(false)
  })

  it('keeps its claims across a drain', async () => {
    // The entry can arrive after the drain that took the patched record.
    fetchMock.mockResolvedValueOnce(jsonResponse())
    await window.fetch('https://api.example.com/late')
    collector.clear()

    expect(consume('https://api.example.com/late', performance.now())).toBe(
      true
    )
  })

  it('hands a held entry back when the call it waited for is dropped', async () => {
    // The buffer can report a load before the patch has the response; the
    // entry is held, and a call the patch then drops leaves it as the record.
    let answer!: (response: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (answer = r)))
    const call = window.fetch('https://api.example.com/save')
    expect(consume('https://api.example.com/save', performance.now())).toBe(
      true
    )
    expect(collector.getArtifacts()).toEqual([])

    answer(new Response(null, { status: 204 }))
    await call
    expect(collector.getArtifacts()).toEqual([
      expect.objectContaining({
        url: 'https://api.example.com/save',
        source: NETWORK_CAPTURE_SOURCE.RESOURCE_TIMING
      })
    ])
  })

  it('drops a held entry once the call it waited for is recorded', async () => {
    let answer!: (response: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (answer = r)))
    const call = window.fetch('https://api.example.com/me')
    expect(consume('https://api.example.com/me', performance.now())).toBe(true)

    answer(jsonResponse())
    await call
    expect(collector.getArtifacts().map((r) => r.source)).toEqual([undefined])
    expect(consume('https://api.example.com/me', performance.now())).toBe(false)
  })

  it('holds one entry per call, so a second entry finds the next call', async () => {
    let answer!: (response: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (answer = r)))
    fetchMock.mockResolvedValueOnce(jsonResponse())
    const first = window.fetch('https://api.example.com/poll')
    await window.fetch('https://api.example.com/poll')

    const now = performance.now()
    expect(consume('https://api.example.com/poll', now)).toBe(true)
    expect(consume('https://api.example.com/poll', now)).toBe(true)
    expect(consume('https://api.example.com/poll', now)).toBe(false)
    answer(jsonResponse())
    await first
    expect(collector.getArtifacts()).toHaveLength(2)
  })
})
