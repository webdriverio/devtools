/** @vitest-environment happy-dom */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import { OrderRecorder, recordsOrder } from '../src/collectors/orderRecorder.js'
import { NetworkRequestCollector } from '../src/collectors/networkRequests.js'

const realSetTimeout = window.setTimeout
const realSetInterval = window.setInterval
const realFrame = window.requestAnimationFrame
const realFetch = window.fetch

afterEach(() => {
  window.setTimeout = realSetTimeout
  window.setInterval = realSetInterval
  window.requestAnimationFrame = realFrame
  window.fetch = realFetch
  delete (globalThis as { __wdioRecordOrder?: boolean }).__wdioRecordOrder
})

const trusted = (type: string, target: EventTarget) => {
  const event = new Event(type, { bubbles: true })
  Object.defineProperty(event, 'isTrusted', { value: true })
  target.dispatchEvent(event)
}

describe('recordsOrder', () => {
  it('is off unless the adapter declared the global ahead of the bundle', () => {
    expect(recordsOrder()).toBe(false)
    ;(globalThis as { __wdioRecordOrder?: boolean }).__wdioRecordOrder = true
    expect(recordsOrder()).toBe(true)
  })
})

describe('OrderRecorder', () => {
  let order: OrderRecorder
  beforeEach(() => {
    order = new OrderRecorder()
  })

  it('numbers timer callbacks in the order they ran, with a mark between them', async () => {
    await new Promise<void>((resolve) => {
      window.setTimeout(() => {
        expect(order.mark().seq).toBe(1)
        window.setTimeout(resolve, 5)
      }, 0)
    })
    const events = order.getArtifacts()
    expect(events.map((e) => [e.kind, e.seq, e.repeat])).toEqual([
      ['timer', 1, false],
      ['timer', 2, false]
    ])
    expect(events[1].delay).toBe(5)
    expect(events.every((e) => e.doc === events[0].doc)).toBe(true)
  })

  it('records the delay a timer was given as a number, as the browser reads it', async () => {
    const set = window.setTimeout as unknown as (
      handler: () => void,
      delay?: unknown
    ) => number
    await new Promise<void>((resolve) => set(resolve, '5'))
    await new Promise<void>((resolve) => set(resolve, 'soon'))
    await new Promise<void>((resolve) => set(resolve))
    expect(order.getArtifacts().map((e) => e.delay)).toEqual([5, 0, 0])
  })

  it('never reads an object delay itself, so its valueOf runs only for the browser', async () => {
    let reads = 0
    const delay = {
      valueOf: () => {
        reads++
        if (reads > 1) {
          throw new Error('read twice')
        }
        return 1
      }
    }
    const set = window.setTimeout as unknown as (
      handler: () => void,
      delay?: unknown
    ) => number
    await new Promise<void>((resolve) => set(resolve, delay))
    expect(order.getArtifacts().map((e) => [e.kind, e.delay])).toEqual([
      ['timer', 0]
    ])
  })

  it('records trusted input events with their target, and ignores page-dispatched ones', () => {
    const button = document.createElement('button')
    button.id = 'continue'
    document.body.append(button)
    trusted('click', button)
    button.dispatchEvent(new Event('click', { bubbles: true }))
    expect(order.getArtifacts()).toEqual([
      expect.objectContaining({
        kind: 'input',
        input: 'click',
        target: 'button#continue',
        seq: 1
      })
    ])
    button.remove()
  })

  it('starts over after a drain clears it, keeping the sequence going', async () => {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
    order.clear()
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
    expect(order.getArtifacts().map((e) => e.seq)).toEqual([2])
  })
})

describe('NetworkRequestCollector with an OrderRecorder', () => {
  it('records each answer as page code gets it, absolute, with its call number, and a failure', async () => {
    window.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/down')) {
        throw new TypeError('Failed to fetch')
      }
      return new Response('{}', {
        headers: { 'content-type': 'application/json' }
      })
    }) as unknown as typeof fetch
    const order = new OrderRecorder()
    new NetworkRequestCollector(order)
    await window.fetch('http://127.0.0.1/user')
    await window.fetch(new URL('/user', 'http://127.0.0.1').href)
    await window.fetch('http://127.0.0.1/down').catch(() => undefined)
    expect(
      order.getArtifacts().map((e) => [e.kind, e.method, e.url, e.call])
    ).toEqual([
      ['answer', 'GET', 'http://127.0.0.1/user', 0],
      ['answer', 'GET', 'http://127.0.0.1/user', 1],
      ['answer-failed', 'GET', 'http://127.0.0.1/down', 0]
    ])
  })
})

describe('OrderRecorder: what page code sees', () => {
  it('records an XHR answer at DONE, before the page handler added after open runs', () => {
    const order = new OrderRecorder()
    new NetworkRequestCollector(order)
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'http://127.0.0.1/user')
    let seenByPage = -1
    xhr.addEventListener('load', () => {
      seenByPage = order.getArtifacts().length
    })
    Object.defineProperty(xhr, 'status', { value: 200, configurable: true })
    xhr.send()
    Object.defineProperty(xhr, 'readyState', { value: 4, configurable: true })
    xhr.dispatchEvent(new Event('readystatechange'))
    xhr.dispatchEvent(new Event('load'))
    expect(seenByPage).toBe(1)
    expect(order.getArtifacts()).toEqual([
      expect.objectContaining({
        kind: 'answer',
        url: 'http://127.0.0.1/user',
        call: 0
      })
    ])
  })

  it('records a successful file read, status 0 with a response URL, as answered, and a network failure as failed', () => {
    const order = new OrderRecorder()
    new NetworkRequestCollector(order)
    const done = (url: string, responseURL: string) => {
      const xhr = new XMLHttpRequest()
      xhr.open('GET', url)
      Object.defineProperty(xhr, 'status', { value: 0, configurable: true })
      xhr.send()
      Object.defineProperty(xhr, 'readyState', { value: 4, configurable: true })
      Object.defineProperty(xhr, 'responseURL', {
        value: responseURL,
        configurable: true
      })
      xhr.dispatchEvent(new Event('readystatechange'))
    }
    done('file:///tmp/data.json', 'file:///tmp/data.json')
    done('http://127.0.0.1/down', '')
    expect(order.getArtifacts().map((e) => e.kind)).toEqual([
      'answer',
      'answer-failed'
    ])
  })

  it("resolves a relative URL against the document's base, once, when the request is made", () => {
    const base = document.createElement('base')
    base.href = 'http://127.0.0.1/api/'
    document.head.append(base)
    try {
      const order = new OrderRecorder()
      const ordered = order.callOf('GET', 'user')
      history.pushState({}, '', '/elsewhere/')
      order.answered('GET', ordered, true)
      expect(order.getArtifacts()[0].url).toBe('http://127.0.0.1/api/user')
    } finally {
      base.remove()
    }
  })

  it('calls an animation-frame callback with window as this, as browsers do', async () => {
    new OrderRecorder()
    const self = await new Promise<unknown>((resolve) =>
      window.requestAnimationFrame(function (this: unknown) {
        resolve(this)
      })
    )
    expect(self).toBe(window)
  })
})
