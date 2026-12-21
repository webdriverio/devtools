import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterAll, describe, expect, it } from 'vitest'
import { ARTIFACTS_MANIFEST_VERSION } from '@wdio/devtools-shared'
import { bytesZipSource } from '@wdio/devtools-trace/trace-reader'
import { clipText } from '../src/budget.js'
import { traceCompare } from '../src/compare.js'
import { widestFitting } from '../src/compare-budget.js'
import { openTrace, openTraceSource } from '../src/open-trace.js'
import type { OpenTraceOptions } from '../src/types.js'
import { fixtureBytes, fixtures, openFixture, openWritten } from './traces.js'

const LOGIN_PASSED = 'wdio-mocha-2026-10-28-14977b93.zip'
const LOGIN_FAILED = 'wdio-mocha-2026-11-10-ee505b9c.zip'
const SELENIUM = 'selenium-mocha-2026-11-10-ee505b9c.zip'
const SLOW_PAGE = 'wdio-mocha-2026-12-10-5d04b624.zip'

type TraceEvent = Record<string, unknown>

/** The fixture with each event of its action stream passed through `edit`. */
function edited(
  zipName: string,
  edit: (event: TraceEvent) => TraceEvent
): Uint8Array {
  const entries = unzipSync(fixtureBytes(zipName))
  entries['trace.trace'] = strToU8(
    strFromU8(entries['trace.trace']!)
      .split('\n')
      .map((line) => (line ? JSON.stringify(edit(JSON.parse(line))) : line))
      .join('\n')
  )
  return zipSync(entries)
}

/** The fixture with the action's end carrying `fields` in place of its error and result. */
function endedWith(zipName: string, callId: string, fields: TraceEvent = {}) {
  return edited(zipName, (event) => {
    if (event.type !== 'after' || event.callId !== callId) {
      return event
    }
    const { error: _error, result: _result, ...rest } = event
    return { ...rest, ...fields }
  })
}

const open = (
  bytes: Uint8Array,
  options: Pick<OpenTraceOptions, 'redact'> = {}
) => openTraceSource(bytesZipSource(bytes), options)

describe('traceCompare', () => {
  it('says two runs of the same trace never diverge', async () => {
    const result = traceCompare(
      await openFixture(LOGIN_FAILED),
      await openFixture(LOGIN_FAILED)
    )
    expect(result).toEqual({
      outcome: { a: 'failed', b: 'failed' },
      actions: { a: 5, b: 5, aligned: 5 }
    })
  })

  it('returns the first action only one side ran, then counts what differs after it', async () => {
    const result = traceCompare(
      await openFixture(LOGIN_PASSED),
      await openFixture(LOGIN_FAILED)
    )
    expect(result).toMatchObject({
      outcome: { a: 'passed', b: 'failed' },
      actions: { a: 11, b: 5, aligned: 5 },
      divergence: {
        a: {
          action: {
            callId: 'call@6',
            title: expect.stringContaining('toBeExisting')
          }
        },
        b: { after: 'call@5' },
        rest: { onlyA: 5, onlyB: 0, statusChanged: 1, errorChanged: 0 }
      }
    })
    expect(result.divergence?.b.action).toBeUndefined()
    expect(result.divergence?.a.after).toBeUndefined()
  })

  it('returns the first pair whose status differs, with a failed assertion expected and actual', async () => {
    const result = traceCompare(
      await openFixture(SELENIUM),
      await open(endedWith(SELENIUM, 'call@15', { result: { passed: true } }))
    )
    expect(result.outcome).toEqual({ a: 'failed', b: 'failed' })
    expect(result.divergence).toMatchObject({
      a: {
        action: {
          callId: 'call@15',
          status: 'failed',
          error: {
            message: expect.stringContaining('strictly equal'),
            expected: '"This Is Not The Heading"',
            actual: '"Login Page"'
          }
        }
      },
      b: { action: { callId: 'call@15' } },
      rest: { onlyA: 0, onlyB: 0, statusChanged: 0, errorChanged: 0 }
    })
    expect(result.divergence?.b.action).not.toHaveProperty('status')
    expect(result.divergence?.b.action).not.toHaveProperty('error')
  })

  it('lists the requests around each side of the divergence', async () => {
    const result = traceCompare(
      await openFixture(SLOW_PAGE),
      await open(endedWith(SLOW_PAGE, 'call@3'))
    )
    const { a, b } = result.divergence!
    expect(a.network.map((row) => row.url)).toContain('/slow_external')
    expect(b.network).toEqual(a.network)
    expect(a.origin).toBe('https://the-internet.herokuapp.com')
    expect(a.console).toEqual([])
  })

  it('holds the result within maxChars, counting the lines and requests left out', async () => {
    const result = traceCompare(
      await openFixture(SLOW_PAGE),
      await open(endedWith(SLOW_PAGE, 'call@3')),
      { maxChars: 1000 }
    )
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(1000)
    const { a, b } = result.divergence!
    expect(a.action?.callId).toBe('call@3')
    expect(b.action?.callId).toBe('call@3')
    expect((a.omittedNetwork ?? 0) + a.network.length).toBeGreaterThan(1)
    expect(a.omittedNetwork).toBeGreaterThan(0)
  })

  it('cuts the text of each action once no line or request is left to drop', async () => {
    const START = 1_700_000_000_000
    const run = (passed: boolean) =>
      openWritten({
        commands: [
          {
            command: 'assert.equal',
            args: [],
            result: {
              passed,
              message: `boom ${'z'.repeat(2_000)}`,
              expected: 'x'.repeat(2_000),
              actual: 'y'.repeat(2_000)
            },
            startTime: START + 100,
            timestamp: START + 200
          }
        ],
        startTime: START
      })
    const result = traceCompare(await run(false), await run(true), {
      maxChars: 1000
    })
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(1000)
    const error = result.divergence?.a.action?.error
    expect(error?.message).toMatch(/^boom z+… \(cut, 2005 chars\)$/)
    expect(error?.message.length).toBeLessThan(300)
    expect(error?.expected).toMatch(/^"x+… \(cut, 2002 chars\)$/)
  })

  it.each(fixtures)(
    'finds no divergence between $zipName and itself',
    async ({ zipName }) => {
      const result = traceCompare(
        await openFixture(zipName),
        await openFixture(zipName)
      )
      expect(result.divergence).toBeUndefined()
      expect(result.actions.aligned).toBe(result.actions.a)
    }
  )

  it('refuses a budget below the smallest any query holds', async () => {
    const handle = await openFixture(LOGIN_FAILED)
    expect(() => traceCompare(handle, handle, { maxChars: 999 })).toThrow(
      'maxChars must be at least 1000'
    )
  })

  it('compares error messages with their numbers masked, so a measured timeout is no difference', async () => {
    const slower = edited(SLOW_PAGE, (event) =>
      event.type === 'after' && event.callId === 'call@3'
        ? {
            ...event,
            error: {
              message:
                'element ("#never-there") still not existing after 6000ms'
            }
          }
        : event
    )
    const result = traceCompare(
      await openFixture(SLOW_PAGE),
      await open(slower)
    )
    expect(result.divergence).toBeUndefined()
  })

  it('masks a typed password in the divergence unless redaction is off', async () => {
    const leaky = endedWith(LOGIN_FAILED, 'call@6', {
      error: { message: 'Received: "barfoo"' }
    })
    const masked = traceCompare(
      await openFixture(LOGIN_FAILED),
      await open(leaky)
    )
    expect(masked.divergence?.b.action?.error?.message).toBe('Received: "••••"')
    const shown = traceCompare(
      await openFixture(LOGIN_FAILED, { redact: false }),
      await open(leaky, { redact: false })
    )
    expect(shown.divergence?.b.action?.error?.message).toBe(
      'Received: "barfoo"'
    )
  })
})

const START = 1_700_000_000_000

/** One click, failed or not, with `lines` console lines of 100 characters logged while it ran. */
function clickRun(failed: boolean, lines = 0) {
  return openWritten({
    commands: [
      {
        command: 'click',
        selector: '#go',
        args: [],
        startTime: START + 100,
        timestamp: START + 200,
        ...(failed ? { error: { name: 'Error', message: 'boom' } } : {})
      }
    ],
    consoleLogs: Array.from({ length: lines }, (_, i) => ({
      type: 'log' as const,
      args: [`${i} ${'x'.repeat(95)}`],
      timestamp: START + 150,
      source: 'browser' as const
    })),
    startTime: START
  })
}

describe('traceCompare at the edges', () => {
  it('returns the first action of the only trace that ran one', async () => {
    const result = traceCompare(
      await openWritten({ commands: [], startTime: START }),
      await clickRun(true)
    )
    expect(result).toMatchObject({
      actions: { a: 0, b: 1, aligned: 0 },
      divergence: {
        a: { console: [], network: [] },
        b: { action: { title: expect.any(String), status: 'failed' } },
        rest: { onlyA: 0, onlyB: 0, statusChanged: 0, errorChanged: 0 }
      }
    })
    expect(result.divergence?.a).not.toHaveProperty('after')
  })

  it('finds no divergence between two traces without actions', async () => {
    const empty = () => openWritten({ commands: [], startTime: START })
    expect(traceCompare(await empty(), await empty())).toMatchObject({
      actions: { a: 0, b: 0, aligned: 0 }
    })
    expect(traceCompare(await empty(), await empty())).not.toHaveProperty(
      'divergence'
    )
  })

  it('parts two different tests at their first different action', async () => {
    const result = traceCompare(
      await openFixture(SLOW_PAGE),
      await openFixture('nightwatch-bdd-2026-12-10-5d04b624.zip')
    )
    expect(result).toMatchObject({
      actions: { a: 2, b: 2, aligned: 1 },
      divergence: {
        a: { action: { callId: 'call@3', status: 'failed' } },
        b: { action: { callId: 'call@4', status: 'failed' } },
        rest: { onlyA: 0, onlyB: 0, statusChanged: 0, errorChanged: 0 }
      }
    })
  })

  it('drops lines from a noisy window in time linear in the budget, keeping all that fit', async () => {
    const maxChars = 200_000
    const [a, b] = [await clickRun(true, 3_000), await clickRun(false, 3_000)]
    const started = performance.now()
    const result = traceCompare(a, b, { maxChars })
    expect(performance.now() - started).toBeLessThan(2000)
    const size = JSON.stringify(result).length
    expect(size).toBeLessThanOrEqual(maxChars)
    expect(size).toBeGreaterThan(maxChars - 200)
    const { a: sideA, b: sideB } = result.divergence!
    expect(sideA.console.length + (sideA.omittedConsole ?? 0)).toBe(3_000)
    expect(sideB.console.length + (sideB.omittedConsole ?? 0)).toBe(3_000)
  })

  it('refuses a budget the divergence cannot fit in, whatever is cut', async () => {
    const long = `call@3${'x'.repeat(1_000)}`
    const renamed = edited(SLOW_PAGE, (event) => {
      const callId = event.callId === 'call@3' ? { callId: long } : {}
      const parentId = event.parentId === 'call@3' ? { parentId: long } : {}
      return { ...event, ...callId, ...parentId }
    })
    const failed = await open(renamed)
    const passed = await open(
      edited(SLOW_PAGE, (event) => {
        const { error: _error, ...rest } = event
        return event.type === 'after' && event.callId === 'call@3'
          ? rest
          : event
      })
    )
    expect(() => traceCompare(failed, passed, { maxChars: 1000 })).toThrow(
      'cannot fit in maxChars 1000'
    )
  })

  it('keeps a cut that fits below one that does not, where short fields shed their cut notes', () => {
    const cut = (text: number) => ({
      a: {
        action: {
          callId: 'call@1',
          title: clipText('t'.repeat(12), text),
          error: { message: clipText('e'.repeat(25), text) }
        },
        console: [],
        network: []
      },
      b: { console: [], network: [] },
      restNotCounted: true as const
    })
    const size = (text: number) => JSON.stringify(cut(text)).length
    expect(size(19)).toBeGreaterThan(size(18))
    expect(size(10)).toBeGreaterThan(size(18))
    expect(widestFitting(cut, size(18))).toEqual(cut(18))
  })
})

describe('traceCompare on two attempts of one test', () => {
  const base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'tq-compare-'))
  )
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

  const put = (file: string, bytes: Uint8Array | string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes)
  }
  put(path.join(base, 'retry', 'trace.zip'), fixtureBytes(SLOW_PAGE))
  put(
    path.join(base, 'retry-retry1', 'trace.zip'),
    endedWith(SLOW_PAGE, 'call@3')
  )
  const attempt = (n: number, state: string) => ({
    attempt: n,
    state,
    startTime: n,
    traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    spanId: `00f067aa0ba902b${n}`,
    ...(n === 1 ? { final: true } : {})
  })
  const zip = (zipPath: string, key: string) => ({
    kind: 'trace',
    path: zipPath,
    scope: 'test',
    key,
    testUids: ['u-slow'],
    retained: true
  })
  put(
    path.join(base, 'devtools-artifacts-s1.json'),
    JSON.stringify({
      manifestVersion: ARTIFACTS_MANIFEST_VERSION,
      sessionId: 's1',
      tests: [
        {
          uid: 'u-slow',
          title: 'waits for the slow page',
          specFile: 'specs/slow.ts',
          state: 'passed',
          attempt: 1,
          attempts: [attempt(0, 'failed'), attempt(1, 'passed')]
        }
      ],
      artifacts: [
        zip('retry/trace.zip', 'u-slow'),
        zip('retry-retry1/trace.zip', 'u-slow-retry1')
      ]
    })
  )

  it('returns where the failed attempt parted from the one that passed', async () => {
    const options = { allowedRoots: [base] }
    const first = await openTrace(base, options, { uid: 'u-slow', attempt: 0 })
    const final = await openTrace(base, options, { uid: 'u-slow' })
    expect([first.test?.attempt, final.test?.attempt]).toEqual([0, 1])
    const result = traceCompare(first.handle, final.handle)
    expect(result).toMatchObject({
      outcome: { a: 'failed', b: 'passed' },
      actions: { a: 2, b: 2, aligned: 2 },
      divergence: {
        a: {
          action: {
            callId: 'call@3',
            status: 'failed',
            error: { message: expect.stringContaining('still not existing') }
          }
        },
        b: { action: { callId: 'call@3' } },
        rest: { onlyA: 0, onlyB: 0, statusChanged: 0, errorChanged: 0 }
      }
    })
  })
})
