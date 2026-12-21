import { describe, expect, it } from 'vitest'
import { traceActions } from '../src/action-list.js'
import { traceConsole } from '../src/console.js'
import { traceNetwork } from '../src/network.js'
import { traceTimeline } from '../src/timeline.js'
import type { TimelineEntry } from '../src/types.js'
import { allPages, openFixture } from './traces.js'

const NIGHTWATCH = 'nightwatch-bdd-2026-11-10-ee505b9c.zip'
const WDIO = 'wdio-mocha-2026-12-10-5d04b624.zip'
const ROOMY = { maxChars: 100_000 }

const timeOf = (entry: TimelineEntry) =>
  entry.kind === 'console' ? entry.timeMs : entry.startMs

describe('traceTimeline around a failed action', () => {
  it('merges the actions, console lines and requests of the window in time order', async () => {
    const handle = await openFixture(NIGHTWATCH)
    const page = traceTimeline(handle, {
      action: 'call@22',
      windowMs: 500,
      ...ROOMY
    })
    const kinds = new Set(page.items.map((entry) => entry.kind))
    expect(kinds).toEqual(new Set(['action', 'console', 'request']))
    const times = page.items.map(timeOf)
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(page.items).toContainEqual({
      kind: 'action',
      callId: 'call@22',
      title: 'assert.textContains("#flash", "You logged into a secure area")',
      startMs: 2205,
      durationMs: 1,
      status: 'failed',
      error: expect.stringContaining('Testing if element <#flash>')
    })
    expect(page.origin).toBe('http://127.0.0.1:4567')
    expect(page.items).toContainEqual(
      expect.objectContaining({ kind: 'request', url: '/login', startMs: 2053 })
    )
  })

  it('holds what the action, console and network queries keep for the same window', async () => {
    const handle = await openFixture(NIGHTWATCH)
    const window = { action: 'call@22', windowMs: 500 }
    const page = traceTimeline(handle, { ...window, ...ROOMY })
    const of = (kind: TimelineEntry['kind']) =>
      page.items.filter((entry) => entry.kind === kind)
    expect(of('console')).toHaveLength(
      traceConsole(handle, { ...window, levels: [], ...ROOMY }).total
    )
    expect(of('request')).toHaveLength(
      traceNetwork(handle, { ...window, ...ROOMY }).total
    )
    expect(
      of('action').map((entry) => 'callId' in entry && entry.callId)
    ).toEqual(['call@18', 'call@19', 'call@20', 'call@21', 'call@22'])
  })

  it('keeps what overlaps a window in ms from the trace start', async () => {
    const handle = await openFixture(WDIO)
    const page = traceTimeline(handle, { fromMs: 2_100, toMs: 2_400, ...ROOMY })
    expect(page.items.map((entry) => entry.kind)).toContain('request')
    expect(page.items).toContainEqual(
      expect.objectContaining({ kind: 'action', callId: 'call@2' })
    )
    expect(page.items).not.toContainEqual(
      expect.objectContaining({ kind: 'action', callId: 'call@3' })
    )
    expect(page.items).toContainEqual(
      expect.objectContaining({
        kind: 'request',
        statusKind: 'pending',
        url: '/slow_external'
      })
    )
  })

  it('lists the whole trace without a window', async () => {
    const handle = await openFixture(WDIO)
    const page = traceTimeline(handle, ROOMY)
    expect(page.total).toBe(
      traceActions(handle).total + traceNetwork(handle, ROOMY).total
    )
  })
})

describe('traceTimeline budget and paging', () => {
  it('pages within the budget, every entry once', async () => {
    const handle = await openFixture(NIGHTWATCH)
    const whole = traceTimeline(handle, ROOMY)
    const pages = allPages((cursor) =>
      traceTimeline(handle, { maxChars: 1_000, cursor })
    )
    expect(pages.length).toBeGreaterThan(1)
    for (const page of pages) {
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(1_000)
    }
    expect(pages.flatMap((page) => page.items)).toHaveLength(whole.total)
  })

  it('refuses a cursor from another window', async () => {
    const handle = await openFixture(NIGHTWATCH)
    const { nextCursor } = traceTimeline(handle, { maxChars: 1_000 })
    expect(() =>
      traceTimeline(handle, { maxChars: 1_000, cursor: nextCursor, toMs: 9e9 })
    ).toThrow('belongs to a different listing')
  })

  it.each([
    [{ fromMs: 500, toMs: 100 }, 'fromMs 500 is after toMs 100'],
    [{ fromMs: Number.NaN }, 'fromMs must be a finite number, got NaN'],
    [{ toMs: Infinity }, 'toMs must be a finite number, got Infinity']
  ])('refuses the window %j', async (window, message) => {
    const handle = await openFixture(NIGHTWATCH)
    expect(() => traceTimeline(handle, window)).toThrow(message)
  })

  it('keeps the actions traceActions keeps for the same window', async () => {
    const handle = await openFixture(NIGHTWATCH)
    for (const [fromMs, toMs] of [
      [1_607, 1_700],
      [2_204.6, 2_205.4],
      [7_000, 7_600]
    ] as const) {
      const actions = traceActions(handle, { fromMs, toMs, ...ROOMY }).items
      const timeline = traceTimeline(handle, { fromMs, toMs, ...ROOMY }).items
      expect(
        timeline.flatMap((entry) =>
          entry.kind === 'action' ? [entry.callId] : []
        )
      ).toEqual(actions.map((row) => row.callId))
    }
  })

  it('refuses a window given both ways', async () => {
    const handle = await openFixture(NIGHTWATCH)
    expect(() =>
      traceTimeline(handle, { action: 'call@22', fromMs: 0 })
    ).toThrow('either fromMs and toMs or an action')
    expect(() => traceTimeline(handle, { windowMs: 10 })).toThrow(
      'windowMs needs an action'
    )
  })
})
