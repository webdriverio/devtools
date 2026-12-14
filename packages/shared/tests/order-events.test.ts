import { describe, it, expect } from 'vitest'

import {
  RECORD_ORDER_GLOBAL,
  isOrderEvent,
  isPageSeq,
  orderEventTime,
  orderRecordingPrelude,
  compareOrderPlace,
  isOrderReplayResult,
  orderReplayPreload,
  replaysInOrder,
  REPLAY_ORDER_GLOBAL,
  isReplayDivergence,
  orderDomHash,
  checksPages,
  sameOrderEffect
} from '../src/order-events.js'

describe('orderRecordingPrelude', () => {
  it('declares the global the page recorder reads', () => {
    expect(orderRecordingPrelude()).toBe(`var ${RECORD_ORDER_GLOBAL} = true;\n`)
  })
})

describe('isPageSeq', () => {
  it('accepts a document and a sequence number, and nothing else', () => {
    expect(isPageSeq({ doc: 1_796_000_000_000, seq: 0 })).toBe(true)
    expect(isPageSeq({ doc: 1, seq: 3 })).toBe(true)
    expect(isPageSeq(null)).toBe(false)
    expect(isPageSeq(true)).toBe(false)
    expect(isPageSeq({ doc: 1 })).toBe(false)
    expect(isPageSeq({ doc: 1, seq: -1 })).toBe(false)
    expect(isPageSeq({ doc: 1, seq: 1.5 })).toBe(false)
    expect(isPageSeq({ doc: Number.NaN, seq: 1 })).toBe(false)
  })
})

describe('isOrderEvent', () => {
  it('accepts an event with a document, sequence number, time and known kind', () => {
    expect(isOrderEvent({ doc: 1, seq: 1, t: 2.5, kind: 'timer' })).toBe(true)
    expect(
      isOrderEvent({ doc: 1, seq: 2, t: 3, kind: 'answer', url: '/u', call: 0 })
    ).toBe(true)
  })

  it('refuses anything else', () => {
    expect(isOrderEvent(null)).toBe(false)
    expect(isOrderEvent('timer')).toBe(false)
    expect(isOrderEvent({ doc: 1, seq: 1, t: 2, kind: 'message' })).toBe(false)
    expect(isOrderEvent({ doc: 1, seq: 1.5, t: 2, kind: 'timer' })).toBe(false)
    expect(isOrderEvent({ doc: 1, seq: 1, kind: 'timer' })).toBe(false)
    expect(isOrderEvent({ seq: 1, t: 2, kind: 'timer' })).toBe(false)
    expect(isOrderEvent({ doc: 1, seq: 0, t: 2, kind: 'timer' })).toBe(false)
    expect(
      isOrderEvent({ doc: 1, seq: 1, t: 2, kind: 'answer', url: { x: 1 } })
    ).toBe(false)
    expect(
      isOrderEvent({ doc: 1, seq: 1, t: 2, kind: 'timer', repeat: 'yes' })
    ).toBe(false)
    expect(
      isOrderEvent({ doc: 1, seq: 1, t: 2, kind: 'timer', effects: ['x', 2] })
    ).toBe(false)
  })

  it("reads back a replay's place and a strict replay's footprint", () => {
    expect(
      isOrderEvent({
        doc: 1,
        seq: 1,
        t: 2,
        kind: 'timer',
        made: 0,
        dom: 'h1',
        effects: ['request GET /user']
      })
    ).toBe(true)
  })
})

describe('orderEventTime', () => {
  it("adds the page-clock time to its document's start", () => {
    expect(orderEventTime({ doc: 1_000, t: 250.5 })).toBe(1_250.5)
  })
})

describe('ordered replay contract', () => {
  it('reads a page step result only when it is well formed', () => {
    expect(isOrderReplayResult({ seen: true, settled: false, doc: 5 })).toBe(
      true
    )
    expect(isOrderReplayResult({ seen: true, settled: false })).toBe(false)
    expect(isOrderReplayResult({ seen: 'yes', settled: true, doc: 5 })).toBe(
      false
    )
    expect(isOrderReplayResult(null)).toBe(false)
  })

  it('orders places by document start, then place in the document', () => {
    expect(
      compareOrderPlace({ doc: 1, seq: 9 }, { doc: 2, seq: 1 })
    ).toBeLessThan(0)
    expect(
      compareOrderPlace({ doc: 2, seq: 3 }, { doc: 2, seq: 1 })
    ).toBeGreaterThan(0)
    expect(compareOrderPlace({ doc: 2, seq: 1 }, { doc: 2, seq: 1 })).toBe(0)
  })

  it('switches the top document to replay through its own preload, and leaves a frame inside it alone', () => {
    const preload = orderReplayPreload()
    const top = {} as Record<string, unknown>
    top.top = top
    new Function('window', `(${preload})()`)(top)
    expect(top[REPLAY_ORDER_GLOBAL]).toBe(true)
    const frame = { top } as Record<string, unknown>
    new Function('window', `(${preload})()`)(frame)
    expect(frame[REPLAY_ORDER_GLOBAL]).toBeUndefined()
  })
})

describe('replaysInOrder', () => {
  const event = { doc: 1, seq: 1, t: 0, kind: 'timer' as const, made: 0 }
  it('is true with page events and a command placed among them', () => {
    expect(
      replaysInOrder({
        orderEvents: [event],
        commands: [{}, { pageSeq: { doc: 1, seq: 1 } }]
      })
    ).toBe(true)
  })

  it('is false without events, or with no command placed', () => {
    expect(
      replaysInOrder({ commands: [{ pageSeq: { doc: 1, seq: 0 } }] })
    ).toBe(false)
    expect(replaysInOrder({ orderEvents: [event], commands: [{}] })).toBe(false)
  })
})

describe('orderDomHash', () => {
  it('is the same for the same markup and differs when the page does', () => {
    const page = '<html><body><h1>Hello Ada</h1></body></html>'
    expect(orderDomHash(page, 'data-wdio-ref')).toMatch(/^[0-9a-f]{8}:\d+$/)
    expect(orderDomHash(page, 'data-wdio-ref')).toBe(
      orderDomHash(page, 'data-wdio-ref')
    )
    expect(orderDomHash(page.replace('Ada', 'Bob'), 'data-wdio-ref')).not.toBe(
      orderDomHash(page, 'data-wdio-ref')
    )
  })

  it('leaves out the ref attribute, whose numbers depend on when the collector ran', () => {
    expect(
      orderDomHash('<p data-wdio-ref="3" id="a">x</p>', 'data-wdio-ref')
    ).toBe(orderDomHash('<p data-wdio-ref="12" id="a">x</p>', 'data-wdio-ref'))
    expect(orderDomHash('<p id="a">x</p>', 'data-wdio-ref')).toBe(
      orderDomHash('<p data-wdio-ref="1" id="a">x</p>', 'data-wdio-ref')
    )
  })
})

describe('isOrderReplayResult with a page footprint', () => {
  it('accepts a string dom and string effects, and rejects any other shape', () => {
    const base = { seen: true, settled: true, doc: 1 }
    expect(isOrderReplayResult({ ...base, dom: 'a:1', effects: ['x'] })).toBe(
      true
    )
    expect(isOrderReplayResult({ ...base, dom: 4 })).toBe(false)
    expect(isOrderReplayResult({ ...base, effects: 'x' })).toBe(false)
    expect(isOrderReplayResult({ ...base, effects: [1] })).toBe(false)
  })
})

describe('isReplayDivergence', () => {
  it('accepts a divergence and rejects anything else a worker could send', () => {
    expect(isReplayDivergence({ check: 'dom', message: 'differs' })).toBe(true)
    expect(isReplayDivergence({ check: 'colour', message: 'x' })).toBe(false)
    expect(isReplayDivergence({ check: 'dom' })).toBe(false)
    expect(isReplayDivergence(null)).toBe(false)
  })
})

describe('checksPages', () => {
  const placed = [{ pageSeq: { doc: 1, seq: 1 } }]
  it('needs an order with what its pages looked like', () => {
    const event = { doc: 1, seq: 1, t: 0, kind: 'timer' as const }
    expect(
      checksPages({
        orderEvents: [{ ...event, dom: 'a:1' }],
        commands: placed
      })
    ).toBe(true)
    expect(checksPages({ orderEvents: [event], commands: placed })).toBe(false)
    expect(
      checksPages({ orderEvents: [{ ...event, dom: 'a:1' }], commands: [] })
    ).toBe(false)
  })
})

describe('sameOrderEffect', () => {
  const stood = new Set([
    'GET https://a.test/poll?t=2 GET https://a.test/poll?t=1'
  ])
  const standsFor = (now: string, was: string) => stood.has(`${now} ${was}`)

  it('takes a request for the recorded one only where the replay matched it to that recorded call', () => {
    expect(sameOrderEffect('timer 100 ms', 'timer 100 ms', standsFor)).toBe(
      true
    )
    expect(
      sameOrderEffect(
        'request GET https://a.test/poll?t=1',
        'request GET https://a.test/poll?t=2#x',
        standsFor
      )
    ).toBe(true)
    expect(
      sameOrderEffect(
        'request GET https://a.test/poll?t=1',
        'request GET https://a.test/poll?t=3',
        standsFor
      )
    ).toBe(false)
    // Only the fragment differs: the same request, which the browser sends without it, so no pairing is needed.
    expect(
      sameOrderEffect(
        'request GET https://a.test/user#old',
        'request GET https://a.test/user#new',
        standsFor
      )
    ).toBe(true)
    expect(
      sameOrderEffect(
        'request GET https://a.test/poll?t=2',
        'request GET https://a.test/poll?t=1',
        standsFor
      )
    ).toBe(false)
    expect(sameOrderEffect('timer 100 ms', 'timer 200 ms', standsFor)).toBe(
      false
    )
    expect(
      sameOrderEffect('request GET https://a.test/poll', undefined, standsFor)
    ).toBe(false)
  })
})
