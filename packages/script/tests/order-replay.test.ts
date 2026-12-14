/** @vitest-environment happy-dom */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { OrderEvent } from '@wdio/devtools-shared'

import { OrderRecorder } from '../src/collectors/orderRecorder.js'
import { OrderReplay, replaysOrder } from '../src/collectors/order-replay.js'
import { unwrapped } from '../src/own-clock.js'

const real = {
  setTimeout: window.setTimeout,
  setInterval: window.setInterval,
  clearTimeout: window.clearTimeout,
  clearInterval: window.clearInterval,
  requestAnimationFrame: window.requestAnimationFrame,
  cancelAnimationFrame: window.cancelAnimationFrame,
  Date: window.Date,
  now: performance.now,
  random: Math.random,
  json: Response.prototype.json,
  text: Response.prototype.text
}

afterEach(() => {
  Object.assign(window, {
    setTimeout: real.setTimeout,
    setInterval: real.setInterval,
    clearTimeout: real.clearTimeout,
    clearInterval: real.clearInterval,
    requestAnimationFrame: real.requestAnimationFrame,
    cancelAnimationFrame: real.cancelAnimationFrame,
    Date: real.Date
  })
  performance.now = real.now
  Math.random = real.random
  Response.prototype.json = real.json
  Response.prototype.text = real.text
  delete (globalThis as { __wdioReplayOrder?: boolean }).__wdioReplayOrder
})

const DOC = 1
const event = (extra: Partial<OrderEvent>): OrderEvent => ({
  doc: DOC,
  seq: 1,
  t: 0,
  kind: 'timer',
  ...extra
})
const tick = () =>
  new Promise<void>((resolve) => unwrapped(window.setTimeout)(resolve, 0))

describe('replaysOrder', () => {
  it('is on only once the replay preload set its global', () => {
    expect(replaysOrder()).toBe(false)
    ;(globalThis as { __wdioReplayOrder?: boolean }).__wdioReplayOrder = true
    expect(replaysOrder()).toBe(true)
  })
})

describe('OrderRecorder in a recorded run', () => {
  it('numbers timers and frames by the order the page made them', async () => {
    const order = new OrderRecorder()
    await new Promise<void>((resolve) => {
      window.setTimeout(() => window.setTimeout(resolve, 0), 0)
    })
    expect(order.getArtifacts().map((e) => [e.kind, e.made])).toEqual([
      ['timer', 0],
      ['timer', 1]
    ])
  })
})

describe('OrderReplay', () => {
  let replay: OrderReplay
  let order: OrderRecorder
  beforeEach(() => {
    replay = new OrderReplay()
    order = new OrderRecorder(replay)
  })

  it('holds a timer until the replay fires it by its place, then records it as a recorded run would', async () => {
    const fired: string[] = []
    window.setTimeout(() => fired.push('first'), 0)
    window.setTimeout(() => fired.push('second'), 0)
    await tick()
    await tick()
    expect(fired).toEqual([])
    expect(
      await replay.run({ step: 'fire', event: event({ made: 1 }) })
    ).toEqual({
      seen: true,
      settled: true,
      doc: Math.round(performance.timeOrigin),
      dom: expect.any(String),
      effects: ['timer 0 ms', 'timer 0 ms']
    })
    expect(fired).toEqual(['second'])
    expect(order.getArtifacts()).toEqual([
      expect.objectContaining({ kind: 'timer', made: 1 })
    ])
    expect(
      await replay.run({ step: 'fire', event: event({ made: 7 }) })
    ).toMatchObject({ seen: false, settled: false })
  })

  it('drops a held timer the page clears, and keeps a held interval for its next release', async () => {
    let ticks = 0
    const cleared = window.setTimeout(() => ticks--, 0)
    window.setInterval(() => ticks++, 10)
    window.clearTimeout(cleared)
    expect(
      (await replay.run({ step: 'fire', event: event({ made: 0 }) })).seen
    ).toBe(false)
    await replay.run({ step: 'fire', event: event({ made: 1 }) })
    await replay.run({ step: 'fire', event: event({ made: 1 }) })
    expect(ticks).toBe(2)
  })

  it('holds animation frames the same way, called with the replay clock', async () => {
    const times: number[] = []
    window.requestAnimationFrame((time) => times.push(time))
    await replay.run({
      step: 'fire',
      event: event({ kind: 'frame', made: 0, t: 42 })
    })
    expect(times).toEqual([42])
  })

  it('pins the clock to each released event and seeds Math.random', async () => {
    expect(performance.now()).toBe(0)
    await replay.run({
      step: 'expect',
      event: event({ kind: 'answer', t: 120 })
    })
    expect(performance.now()).toBe(120)
    // On the recorded document's clock: its start (the event's doc) plus the event's time.
    expect(Date.now()).toBe(DOC + 120)
    expect(new Date().getTime()).toBe(Date.now())
    expect(new Date(5).getTime()).toBe(5)
    expect(new Date() instanceof Date).toBe(true)
    expect(typeof Date()).toBe('string')
    // An earlier event does not turn the clock back.
    await replay.run({
      step: 'expect',
      event: event({ kind: 'answer', t: 50 })
    })
    expect(performance.now()).toBe(120)
    const first = [Math.random(), Math.random()]
    Math.random = real.random
    new OrderReplay()
    expect([Math.random(), Math.random()]).toEqual(first)
  })

  it('leaves the clock alone when asked to fire a timer the page has not made yet', async () => {
    const result = await replay.run({
      step: 'fire',
      event: event({ kind: 'timer', made: 3, t: 400 })
    })
    expect(result.seen).toBe(false)
    expect(performance.now()).toBe(0)
  })

  it('leaves the real clock to the collector', () => {
    expect(unwrapped(Date.now)).toBe(real.Date.now)
    expect(unwrapped(performance.now)).toBe(real.now)
  })

  it('reports an answer seen once the page got it, and settles once the body its handler reads has arrived', async () => {
    const answer = event({
      kind: 'answer',
      method: 'GET',
      url: 'http://127.0.0.1/user',
      call: 0
    })
    let handled = false
    const reading = new Response('{"name":"Ada"}').json().then(() => {
      handled = true
    })
    replay.saw(answer)
    expect(await replay.run({ step: 'settle', event: answer })).toMatchObject({
      seen: true,
      settled: true
    })
    expect(handled).toBe(true)
    await reading
  })

  it('takes an answer whose query changed this run for the recorded one to its path, each once', async () => {
    const answer = (url: string, effects: string[]) =>
      event({ kind: 'answer', method: 'GET', url, call: 0, effects })
    replay.saw(answer('http://127.0.0.1/poll?t=new1', ['a']))
    replay.saw(answer('http://127.0.0.1/poll?t=new2', ['b']))
    const first = await replay.run({
      step: 'settle',
      event: answer('http://127.0.0.1/poll?t=old1', []),
      within: 50
    })
    const second = await replay.run({
      step: 'settle',
      event: answer('http://127.0.0.1/poll?t=old2', []),
      within: 50
    })
    const third = await replay.run({
      step: 'settle',
      event: answer('http://127.0.0.1/poll?t=old3', []),
      within: 50
    })
    expect([first.seen, first.effects]).toEqual([true, ['a']])
    expect([second.seen, second.effects]).toEqual([true, ['b']])
    expect(third.seen).toBe(false)
  })

  it('does nothing for a step meant for another document', async () => {
    const fired: string[] = []
    window.setTimeout(() => fired.push('ran'), 0)
    const own = Math.round(performance.timeOrigin)
    expect(
      await replay.run({
        step: 'fire',
        event: event({ made: 0 }),
        doc: own + 1
      })
    ).toEqual({ seen: false, settled: false, doc: own })
    expect(fired).toEqual([])
  })

  it('does not wait for a body read the page started before the event, such as a stream it keeps open', async () => {
    const stream = new Response(new ReadableStream()).text()
    await replay.run({
      step: 'expect',
      event: event({ kind: 'answer', url: 'http://127.0.0.1/a', call: 0 })
    })
    replay.saw(
      event({
        kind: 'answer',
        method: 'GET',
        url: 'http://127.0.0.1/a',
        call: 0
      })
    )
    expect(
      await replay.run({
        step: 'settle',
        event: event({
          kind: 'answer',
          method: 'GET',
          url: 'http://127.0.0.1/a',
          call: 0
        })
      })
    ).toMatchObject({ seen: true, settled: true })
    void stream
  })

  it('runs a held timer on its own once it is long overdue, so nothing waiting on it hangs', async () => {
    vi.useFakeTimers()
    try {
      const fresh = new OrderReplay()
      new OrderRecorder(fresh)
      const fired: string[] = []
      window.setTimeout(() => fired.push('ran'), 100)
      await vi.advanceTimersByTimeAsync(5000)
      expect(fired).toEqual([])
      await vi.advanceTimersByTimeAsync(200)
      expect(fired).toEqual(['ran'])
      expect(
        (await fresh.run({ step: 'expect', event: event({ made: 0 }) })).seen
      ).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for the nth input of the document', async () => {
    const pending = replay.run({
      step: 'settle',
      event: event({ kind: 'input' }),
      nth: 1
    })
    replay.saw(event({ kind: 'input', seq: 1 }))
    replay.saw(event({ kind: 'input', seq: 2, dom: 'abc:1' }))
    expect(await pending).toMatchObject({ seen: true, dom: 'abc:1' })
    // Read once: the record is let go after its step.
    expect(
      await replay.run({
        step: 'settle',
        event: event({ kind: 'input' }),
        nth: 1
      })
    ).not.toHaveProperty('dom')
  })
})

describe('the replay’s clock', () => {
  it('reads the recorded page’s date once a step names its document', async () => {
    const replay = new OrderReplay()
    new OrderRecorder(replay)
    const recordedStart = Date.UTC(2026, 11, 10, 9, 30)
    await replay.run({
      step: 'expect',
      event: event({ doc: recordedStart, t: 1500, kind: 'answer', url: 'u' })
    })
    expect(Date.now()).toBe(recordedStart + 1500)
    expect(new Date().toISOString()).toBe('2026-12-10T09:30:01.500Z')
  })
})

describe('what a replay compares at each step', () => {
  const ownDoc = () => Math.round(performance.timeOrigin)

  it('stamps each event with the page as the events before it left it, and what the page did since', () => {
    document.body.innerHTML = '<p id="greeting"></p>'
    const order = new OrderRecorder()
    window.setTimeout(() => {}, 150)
    order.answered('GET', order.callOf('GET', '/user'), true)
    const [answer] = order.getArtifacts()
    expect(answer.effects).toEqual([
      'timer 150 ms',
      `request GET ${new URL('/user', document.baseURI).href}`
    ])
    const before = answer.dom
    document.getElementById('greeting')!.textContent = 'Hello Ada'
    order.answered('GET', order.callOf('GET', '/settings'), true)
    const settings = order.getArtifacts()[1]
    expect(settings.dom).toMatch(/^[0-9a-f]{8}:\d+$/)
    expect(settings.dom).not.toBe(before)
  })

  it('places a command with the page as it is, the same for the same page', () => {
    document.body.innerHTML = '<p>same</p>'
    const first = new OrderRecorder().mark().dom
    expect(first).toBeDefined()
    expect(new OrderRecorder().mark().dom).toBe(first)
  })

  it('leaves the collector’s own ref attributes out of the hash', () => {
    document.body.innerHTML = '<p data-wdio-ref="3">same</p>'
    const stamped = new OrderRecorder().mark().dom
    document.body.innerHTML = '<p data-wdio-ref="41">same</p>'
    expect(new OrderRecorder().mark().dom).toBe(stamped)
  })

  it('notes a cleared timer in a recorded run too', () => {
    const order = new OrderRecorder()
    window.clearTimeout(window.setTimeout(() => {}, 10))
    order.answered('GET', order.callOf('GET', '/a'), true)
    expect(order.getArtifacts()[0].effects).toEqual([
      'timer 10 ms',
      'cleared a timer',
      `request GET ${new URL('/a', document.baseURI).href}`
    ])
  })

  it('keeps every answer’s record until its step reads it, however many a script’s requests piled up', async () => {
    const replay = new OrderReplay()
    const answerOf = (call: number) =>
      event({ kind: 'answer', method: 'GET', url: 'http://127.0.0.1/a', call })
    replay.saw({ ...answerOf(0), dom: 'first:1' })
    for (let call = 1; call <= 300; call++) {
      replay.saw(answerOf(call))
    }
    expect(
      await replay.run({ step: 'settle', event: answerOf(0) })
    ).toMatchObject({ seen: true, dom: 'first:1', effects: [] })
  })

  it('reports the page now for a state step, and nothing for another document', async () => {
    document.body.innerHTML = '<p>now</p>'
    const order = new OrderRecorder(new OrderReplay())
    const state = await order.replay({ step: 'state', doc: ownDoc() })
    expect(state).toEqual({
      seen: true,
      settled: true,
      doc: ownDoc(),
      dom: order.mark().dom
    })
    expect(await order.replay({ step: 'state', doc: ownDoc() + 1 })).toEqual({
      seen: false,
      settled: false,
      doc: ownDoc()
    })
    expect(new OrderRecorder().replay({ step: 'state' })).toBeNull()
  })

  it('gives up on an input it was not shown within the bound the step names', async () => {
    const replay = new OrderReplay()
    const started = Date.now()
    const result = await replay.run({
      step: 'settle',
      event: event({ kind: 'input' }),
      nth: 0,
      within: 30
    })
    expect(result.seen).toBe(false)
    // Far short of the page's own 1.5 s bound.
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
