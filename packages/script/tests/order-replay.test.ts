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
      doc: Math.round(performance.timeOrigin)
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
    expect(Date.now()).toBe(Math.floor(performance.timeOrigin + 120))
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
    replay.sawAnswer('GET', 'http://127.0.0.1/user', 0)
    expect(await replay.run({ step: 'settle', event: answer })).toMatchObject({
      seen: true,
      settled: true
    })
    expect(handled).toBe(true)
    await reading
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
    replay.sawAnswer('GET', 'http://127.0.0.1/a', 0)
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
    replay.sawInput()
    replay.sawInput()
    expect((await pending).seen).toBe(true)
  })

  it('gives up on an input it was not shown within the bound the step names', async () => {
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
