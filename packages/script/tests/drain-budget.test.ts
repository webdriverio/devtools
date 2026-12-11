import { describe, it, expect } from 'vitest'
import {
  emptyTraceData,
  jsonBytes,
  takeWithinBudget,
  type DrainLimits,
  type TraceDataLists
} from '../src/drain-budget.js'

const LIMITS: DrainLimits = { drain: 1000, item: 3000 }

function mutation(text: string, timestamp = 1): TraceMutation {
  return {
    type: 'characterData',
    newTextContent: text,
    addedNodes: [],
    removedNodes: [],
    timestamp
  }
}

function lists(partial: Partial<TraceDataLists>): TraceDataLists {
  return { ...emptyTraceData(), ...partial }
}

describe('jsonBytes', () => {
  it('counts UTF-8 bytes, not characters', () => {
    expect(jsonBytes('é')).toBe(4)
    expect(jsonBytes('€')).toBe(5)
  })

  it('reads an unserialisable value as 0', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(jsonBytes(cyclic)).toBe(0)
  })
})

describe('takeWithinBudget', () => {
  it('returns everything when it fits', () => {
    const data = lists({ mutations: [mutation('a')], traceLogs: ['x'] })
    const { sent, held, heldCount } = takeWithinBudget(data, LIMITS)
    expect(sent).toEqual(data)
    expect(held).toEqual(emptyTraceData())
    expect(heldCount).toBe(0)
  })

  it('holds what does not fit, in order, for the next drain', () => {
    const mutations = Array.from({ length: 10 }, (_, i) =>
      mutation('m'.repeat(200), i)
    )
    const first = takeWithinBudget(lists({ mutations }), LIMITS)
    expect(first.bytes).toBeLessThanOrEqual(LIMITS.drain)
    expect(first.sent.mutations.length).toBeGreaterThan(0)
    expect(first.heldCount).toBe(10 - first.sent.mutations.length)
    expect([...first.sent.mutations, ...first.held.mutations]).toEqual(
      mutations
    )
  })

  it('lets small items of another list fill the space a large one left', () => {
    const data = lists({
      mutations: [mutation('m'.repeat(600)), mutation('m'.repeat(600))],
      traceLogs: ['short']
    })
    const { sent, held } = takeWithinBudget(data, LIMITS)
    expect(sent.traceLogs).toEqual(['short'])
    expect(sent.mutations).toHaveLength(1)
    expect(held.mutations).toHaveLength(1)
  })

  it('sends a DOM change over the drain budget whole, in a drain of its own', () => {
    const big = mutation('m'.repeat(5000))
    const data = lists({ mutations: [mutation('small'), big] })
    const first = takeWithinBudget(data, LIMITS)
    expect(first.sent.mutations).toEqual([mutation('small')])
    const second = takeWithinBudget(first.held, LIMITS)
    expect(second.sent.mutations).toEqual([big])
    expect(second.bytes).toBeGreaterThan(LIMITS.drain)
    expect(second.heldCount).toBe(0)
  })

  it('keeps a network row over the item limit, replacing only its large body', () => {
    const row: NetworkRequest = {
      id: 'r1',
      url: 'https://example.test/api',
      method: 'POST',
      type: 'fetch',
      timestamp: 1,
      startTime: 1,
      requestBody: '{"q":1}',
      responseBody: 'x'.repeat(5000)
    }
    const { sent } = takeWithinBudget(lists({ networkRequests: [row] }), LIMITS)
    const [kept] = sent.networkRequests
    expect(kept.url).toBe(row.url)
    expect(kept.requestBody).toBe('{"q":1}')
    expect(kept.responseBody).toMatch(/^\[body left out: body of/)
  })

  it('replaces a large body inside a redirect child', () => {
    const child: NetworkRequest = {
      id: 'r1#1',
      url: 'https://example.test/next',
      method: 'GET',
      type: 'fetch',
      timestamp: 1,
      startTime: 1,
      responseBody: 'x'.repeat(5000)
    }
    const row: NetworkRequest = { ...child, id: 'r1', children: [child] }
    const { sent } = takeWithinBudget(lists({ networkRequests: [row] }), LIMITS)
    expect(sent.networkRequests[0].children?.[0].responseBody).toMatch(
      /^\[body left out/
    )
  })

  it('keeps a console entry over the item limit with its arguments replaced', () => {
    const entry: ConsoleLogs = {
      type: 'log',
      args: ['y'.repeat(5000)],
      timestamp: 1
    }
    const { sent } = takeWithinBudget(lists({ consoleLogs: [entry] }), LIMITS)
    expect(sent.consoleLogs[0].type).toBe('log')
    expect(sent.consoleLogs[0].args).toHaveLength(1)
    expect(String(sent.consoleLogs[0].args[0])).toMatch(
      /^\[arguments left out: console entry of/
    )
  })

  it('cuts an error over the item limit to a preview', () => {
    const { sent } = takeWithinBudget(
      lists({ errors: ['e'.repeat(5000)] }),
      LIMITS
    )
    expect(sent.errors[0].length).toBeLessThan(2200)
    expect(sent.errors[0]).toMatch(/\[text of .* MB, over the/)
  })

  it('leaves an item between the drain budget and the item limit as it is', () => {
    const entry: ConsoleLogs = {
      type: 'log',
      args: ['y'.repeat(2000)],
      timestamp: 1
    }
    const { sent } = takeWithinBudget(lists({ consoleLogs: [entry] }), LIMITS)
    expect(sent.consoleLogs).toEqual([entry])
  })
})

describe('takeWithinBudget: order events', () => {
  it('sends order events within the budget and holds the rest, in order', () => {
    const event = (seq: number) => ({
      doc: 1,
      seq,
      t: seq,
      kind: 'timer' as const
    })
    const size = JSON.stringify(event(1)).length
    const { sent, held } = takeWithinBudget(
      lists({ orderEvents: [event(1), event(2), event(3)] }),
      { drain: size * 2 + 1, item: 1_000 }
    )
    expect(sent.orderEvents.map((e) => e.seq)).toEqual([1, 2])
    expect(held.orderEvents.map((e) => e.seq)).toEqual([3])
  })
})
