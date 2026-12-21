import { REDACTED_SECRET as M } from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'
import { patternRedactor } from '../src/redact-patterns.js'

const fields = patternRedactor({ bodyFields: ['apiSecret'] })!
const params = patternRedactor({ queryParams: ['access_token'] })!

describe('body fields', () => {
  it('masks a JSON string, scalar, list or object value and keeps the rest', () => {
    expect(fields.text('{"apiSecret":"a\\"b","x":1}')).toBe(
      `{"apiSecret":"${M}","x":1}`
    )
    expect(fields.text('{"apiSecret": 12345, "x": true}')).toBe(
      `{"apiSecret": "${M}", "x": true}`
    )
    expect(fields.text('{"apiSecret":["a",{"b":"]"}],"x":1}')).toBe(
      `{"apiSecret":"${M}","x":1}`
    )
    expect(fields.text('{"APISECRET":{"a":"}"},"x":1}')).toBe(
      `{"APISECRET":"${M}","x":1}`
    )
  })

  it('masks a value the text ends inside', () => {
    expect(fields.text('{"apiSecret":"abcdef')).toBe(`{"apiSecret":"${M}"`)
    expect(fields.text('{"apiSecret":[{"a":"b"')).toBe(`{"apiSecret":"${M}"`)
  })

  it('masks a field in JSON held inside a JSON string', () => {
    const nested = JSON.stringify({
      raw: JSON.stringify({ apiSecret: 'a"b\\c', x: 1 })
    })
    const masked = fields.text(nested)
    expect(JSON.parse(JSON.parse(masked).raw)).toEqual({ apiSecret: M, x: 1 })
  })

  it('masks a field in JSON held inside a JSON string when its name needs escaping', () => {
    const quoted = patternRedactor({ bodyFields: ['a"b'] })!
    const nested = JSON.stringify({
      raw: JSON.stringify({ 'a"b': 'hidden-value' })
    })
    expect(JSON.parse(JSON.parse(quoted.text(nested)).raw)).toEqual({
      'a"b': M
    })
  })

  it('masks a value running onto later lines, keeping the line count', () => {
    const text = '{\n  "apiSecret": [\n    "hidden-value"\n  ],\n  "x": 1\n}'
    const masked = fields.text(text)
    expect(masked).not.toContain('hidden-value')
    expect(masked.split('\n')).toHaveLength(text.split('\n').length)
    expect(JSON.parse(masked)).toEqual({ apiSecret: M, x: 1 })
  })

  it('takes neither a value that reads like the name nor a longer name', () => {
    const text =
      '{"note":"apiSecret","apiSecretList":"kept","x-apiSecret":"kept"}'
    expect(fields.text(text)).toBe(text)
  })

  it('masks a form field at the start of a body or after a separator', () => {
    expect(fields.text('apiSecret=abc&b=1')).toBe(`apiSecret=${M}&b=1`)
    expect(fields.text('b=1&apisecret=abc')).toBe(`b=1&apisecret=${M}`)
  })

  it('reads a name literally, not as a pattern', () => {
    const dotted = patternRedactor({ bodyFields: ['a.b'] })!
    expect(dotted.text('{"axb":"v","a.b":"w"}')).toBe(
      `{"axb":"v","a.b":"${M}"}`
    )
  })
})

describe('query parameters', () => {
  it('masks a parameter whose separators were written as JSON escapes', () => {
    const token = patternRedactor({ queryParams: ['token'] })!
    expect(
      token.text('{"next":"https://h/p?a=1\\u0026token\\u003dabc123"}')
    ).toBe(`{"next":"https://h/p?a=1\\u0026token\\u003d${M}"}`)
    expect(
      token.text('{"next":"https://h/p\\u003Ftoken=abc123"}')
    ).not.toContain('abc123')
  })

  it('masks a parameter of a URL encoded twice or more inside another', () => {
    const token = patternRedactor({ queryParams: ['token'] })!
    const twice = '?next=https%253A%252F%252Fh%252Fp%253Ftoken%253Dabc123'
    expect(token.text(twice)).toBe(
      `?next=https%253A%252F%252Fh%252Fp%253Ftoken%253D${M}`
    )
    expect(token.text('?n=%25253Ftoken%25253Dabc123')).not.toContain('abc123')
    expect(token.text('?n=%2526token%2526x')).toBe('?n=%2526token%2526x')
  })

  it('masks the value up to the next parameter or fragment, in any case', () => {
    expect(params.text('/p?access_token=abc&b=1#h')).toBe(
      `/p?access_token=${M}&b=1#h`
    )
    expect(params.text('/p?ACCESS_TOKEN=abc')).toBe(`/p?ACCESS_TOKEN=${M}`)
    expect(params.text('<a href="/p?b=1&amp;access_token=abc&amp;c=2">')).toBe(
      `<a href="/p?b=1&amp;access_token=${M}&amp;c=2">`
    )
  })

  it('masks a parameter of a URL encoded inside another, to the end of the outer value', () => {
    const url = `/login?next=${encodeURIComponent('/cb?access_token=abc&x=1')}&y=2`
    expect(params.text(url)).toBe(`/login?next=%2Fcb%3Faccess_token%3D${M}&y=2`)
  })

  it('leaves a longer name, an empty value and the same name as a JSON key alone', () => {
    const text = '/p?my_access_token=abc&access_token=&x={"access_token":"v"}'
    expect(params.text(text)).toBe(text)
  })
})

describe('headers and texts', () => {
  const both = patternRedactor({
    headers: ['X-Api-Key'],
    text: ['acct 4417/Zq9']
  })!

  it('masks a header name as a form field and query parameter too', () => {
    expect(both.text('x-api-key=k-777&b=1')).toBe(`x-api-key=${M}&b=1`)
    expect(both.text('/p?X-Api-Key=k-777')).toBe(`/p?X-Api-Key=${M}`)
  })

  it('names a header in any case, and masks it as a JSON key', () => {
    expect(both.header('x-api-key')).toBe(true)
    expect(both.header('accept')).toBe(false)
    expect(both.text('{"x-api-key":"k1","accept":"json"}')).toBe(
      `{"x-api-key":"${M}","accept":"json"}`
    )
  })

  it('masks a text as written and encoded', () => {
    expect(
      both.text('id acct 4417/Zq9, acct%204417%2FZq9, acct+4417%2FZq9')
    ).toBe(`id ${M}, ${M}, ${M}`)
  })

  it('is undefined when nothing is named', () => {
    expect(patternRedactor({})).toBeUndefined()
    expect(patternRedactor({ headers: [] })).toBeUndefined()
  })
})

describe('cost', () => {
  it('stays linear on text built to make a scanner backtrack', () => {
    const both = patternRedactor({
      bodyFields: ['apiSecret'],
      queryParams: ['access_token']
    })!
    const inputs = [
      '"apiSecret"'.repeat(100_000),
      '"apiSecret" : '.repeat(100_000),
      '{"apiSecret":['.repeat(100_000),
      '?access_token'.repeat(100_000),
      `?n=%${'25'.repeat(500_000)}`,
      '%25%25%2'.repeat(100_000),
      `?access_token=${'a'.repeat(1_000_000)}`
    ]
    const started = performance.now()
    for (const input of inputs) {
      both.text(input)
    }
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})
