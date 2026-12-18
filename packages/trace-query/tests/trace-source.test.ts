import { describe, expect, it } from 'vitest'
import { REDACTED_SECRET } from '@wdio/devtools-shared'
import { traceSource } from '../src/trace-source.js'
import { openFixture, openWritten } from './traces.js'

const NIGHTWATCH = 'nightwatch-bdd-2026-11-10-ee505b9c.zip'
const SPEC =
  '/home/runner/work/devtools/devtools/examples/nightwatch/bdd/smoke-test.js'

describe('traceSource', () => {
  it('shows the test source around an action’s call site, marking its line', async () => {
    const handle = await openFixture(NIGHTWATCH)
    expect(traceSource(handle, { callId: 'call@22', contextLines: 1 })).toEqual(
      {
        file: SPEC,
        line: 56,
        source: [
          " 55 |     await browser.waitForElementVisible('#flash', 5000)",
          ">56 |     browser.assert.textContains('#flash', 'You logged into a secure area')",
          ' 57 |   })'
        ]
      }
    )
  })

  it('shows the lines around a file and line, 3 on each side unless told', async () => {
    const handle = await openFixture(NIGHTWATCH)
    const result = traceSource(handle, { file: SPEC, line: 30 })
    expect(result.line).toBe(30)
    expect(result.source).toHaveLength(7)
    expect(result.source[3]).toBe(
      '>30 |     await browser.url(`${BASE_URL}/login`)'
    )
  })

  it('finds a file by the end of its captured path', async () => {
    const handle = await openFixture(NIGHTWATCH)
    const result = traceSource(handle, {
      file: 'examples/nightwatch/bdd/smoke-test.js',
      line: 30,
      contextLines: 0
    })
    expect(result).toEqual({
      file: SPEC,
      line: 30,
      source: ['>30 |     await browser.url(`${BASE_URL}/login`)']
    })
  })

  it('asks for the whole path when its end names several captured files', async () => {
    const click = (callSource: string) => ({
      command: 'click',
      args: [],
      timestamp: 1_000,
      startTime: 900,
      callSource
    })
    const handle = await openWritten({
      commands: [click('/a/spec.ts:1'), click('/b/spec.ts:1')],
      sources: { '/a/spec.ts': 'a', '/b/spec.ts': 'b' },
      startTime: 0
    })
    expect(() => traceSource(handle, { file: 'spec.ts', line: 1 })).toThrow(
      'spec.ts names 2 captured files; give one whole:\n  - /a/spec.ts\n  - /b/spec.ts'
    )
  })

  it('reads a file and line when callId is given as undefined', async () => {
    const handle = await openFixture(NIGHTWATCH)
    const result = traceSource(handle, {
      callId: undefined,
      file: SPEC,
      line: 30,
      contextLines: 0
    })
    expect(result.source).toEqual([
      '>30 |     await browser.url(`${BASE_URL}/login`)'
    ])
  })

  it.each([
    [{ line: 30 }, 'Give a callId, or a file and a line'],
    [{ file: SPEC }, 'Give a callId, or a file and a line'],
    [
      { callId: 'call@22', file: SPEC },
      'Give either a callId or a file and a line, not both'
    ],
    [
      { callId: 'call@22', line: 3 },
      'Give either a callId or a file and a line, not both'
    ]
  ])('refuses %j', async (site, message) => {
    const handle = await openFixture(NIGHTWATCH)
    expect(() => traceSource(handle, site)).toThrow(message)
  })

  it('masks a password the run typed', async () => {
    const handle = await openFixture(NIGHTWATCH)
    const { source } = traceSource(handle, { file: SPEC, line: 33 })
    expect(source[3]).toBe(
      `>33 |     await browser.setValue('#password', '${REDACTED_SECRET}')`
    )
  })

  it('names the files the trace captured when asked for another', async () => {
    const handle = await openFixture(NIGHTWATCH)
    expect(() =>
      traceSource(handle, { file: '/project/other.spec.ts', line: 1 })
    ).toThrow(
      `The trace captured no source for /project/other.spec.ts; it holds:\n  - ${SPEC}`
    )
  })

  it('refuses a line the file does not have', async () => {
    const handle = await openFixture(NIGHTWATCH)
    expect(() => traceSource(handle, { file: SPEC, line: 500 })).toThrow(
      `${SPEC} has no line 500; it has 69`
    )
  })

  it('says when an action records no call site', async () => {
    const handle = await openWritten({
      commands: [
        { command: 'click', args: [], timestamp: 1_000, startTime: 900 }
      ],
      startTime: 0
    })
    expect(() => traceSource(handle, { callId: 'call@1' })).toThrow(
      'The action "call@1" records no call site'
    )
  })

  it('drops context lines until the result fits its budget', async () => {
    const long = Array.from(
      { length: 120 },
      (_, i) => `${i} ${'x'.repeat(150)}`
    )
    const handle = await openWritten({
      commands: [
        {
          command: 'click',
          args: [],
          timestamp: 1_000,
          startTime: 900,
          callSource: '/spec.ts:60'
        }
      ],
      sources: { '/spec.ts': long.join('\n') },
      startTime: 0
    })
    const result = traceSource(handle, {
      file: '/spec.ts',
      line: 60,
      contextLines: 50,
      maxChars: 1_000
    })
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(1_000)
    expect(result.source.length).toBeGreaterThan(1)
    expect(result.source.length).toBeLessThan(101)
    expect(result.source.some((line) => line.startsWith('>60 |'))).toBe(true)
  })

  it('cuts the marked line against its escaped length when it alone overruns the budget', async () => {
    const handle = await openWritten({
      commands: [
        {
          command: 'click',
          args: [],
          timestamp: 1_000,
          startTime: 900,
          callSource: '/spec.ts:1'
        }
      ],
      sources: { '/spec.ts': '\u0001'.repeat(200) },
      startTime: 0
    })
    const result = traceSource(handle, {
      file: '/spec.ts',
      line: 1,
      contextLines: 0,
      maxChars: 1_000
    })
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(1_000)
    expect(result.file).toBe('/spec.ts')
    expect(result.source[0]).toMatch(/^>1 \| \u0001+… \(cut, 200 chars\)$/)
  })

  it.each([-1, 51, 1.5])('refuses contextLines %s', async (contextLines) => {
    const handle = await openFixture(NIGHTWATCH)
    expect(() =>
      traceSource(handle, { file: SPEC, line: 30, contextLines })
    ).toThrow('contextLines must be an integer from 0 to 50')
  })
})
