import { REDACTED_SECRET } from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'
import type { TraceState } from '../src/open-trace.js'
import { traceRedactor } from '../src/redaction.js'
import {
  matchedText,
  returnedText,
  returnedValue,
  VALUE_TOO_DEEP
} from '../src/returned-text.js'

const PASSWORD = 'hunter22-x'

const REDACTING = {
  redactor: traceRedactor({
    commands: [
      {
        command: 'setValue',
        selector: '#password',
        args: ['#password', PASSWORD],
        timestamp: 0
      }
    ],
    mutations: []
  })
} as TraceState
const PLAIN = {} as TraceState

function value(captured: unknown, state = PLAIN, maxChars = 100) {
  return returnedValue(captured, { state, kind: 'value', maxChars })
}

describe('returnedValue', () => {
  it('writes a value as JSON, so a string reads apart from a number', () => {
    expect(value('5')).toBe('"5"')
    expect(value(5)).toBe('5')
  })

  it('cuts a long value', () => {
    expect(value(['a'.repeat(40)], PLAIN, 30)).toBe(
      '["aaaaaaaaaaa… (cut, 44 chars)'
    )
  })

  it('has nothing for a value with no JSON form', () => {
    expect(value(undefined)).toBeUndefined()
  })

  it('masks a typed password before it cuts, so no start of it shows', () => {
    expect(value({ typed: PASSWORD }, REDACTING)).toBe(
      `{"typed":"${REDACTED_SECRET}"}`
    )
    const cut = value(`${PASSWORD}${'x'.repeat(200)}`, REDACTING, 30)
    expect(cut).not.toContain('hunter')
  })

  it('masks a cookie by its key and a credential header by its name', () => {
    expect(
      value(
        { headers: { Authorization: 'Bearer abc123' }, accept: 'json' },
        REDACTING
      )
    ).toBe(`{"headers":{"Authorization":"${REDACTED_SECRET}"},"accept":"json"}`)
  })

  it.each([1_000, 4_000, 5_000])(
    'returns no credential or password from a value nested %i deep',
    (depth) => {
      let deep: unknown = PASSWORD
      for (let level = 0; level < depth; level++) {
        deep = [deep]
      }
      const json = returnedValue(
        { headers: { Authorization: 'Bearer abc123' }, deep },
        { state: REDACTING, kind: 'value', maxChars: 1_000_000 }
      )
      expect(json).not.toContain('abc123')
      expect(json).not.toContain(PASSWORD)
    }
  )

  it('leaves out a value too deep to walk, saying so', () => {
    let deep: unknown = 'x'
    for (let level = 0; level < 20_000; level++) {
      deep = { a: deep }
    }
    expect(() => REDACTING.redactor!.value(deep)).toThrow()
    expect(value(deep, REDACTING)).toBe(JSON.stringify(VALUE_TOO_DEEP))
  })
})

describe('returnedText and matchedText', () => {
  it('masks a credential header whatever its value', () => {
    expect(
      returnedText('abc', {
        state: REDACTING,
        kind: 'header',
        field: 'requestHeaders',
        name: 'COOKIE',
        maxChars: 100
      })
    ).toBe(REDACTED_SECRET)
  })

  it('leaves text alone when redaction is off', () => {
    expect(
      returnedText(`login ${PASSWORD}`, {
        state: PLAIN,
        kind: 'console',
        maxChars: 100
      })
    ).toBe(`login ${PASSWORD}`)
    expect(matchedText(PLAIN, PASSWORD)).toBe(PASSWORD)
  })

  it('matches what a result shows, so a search cannot find a masked value', () => {
    expect(matchedText(REDACTING, `login ${PASSWORD}`)).toBe(
      `login ${REDACTED_SECRET}`
    )
  })
})
