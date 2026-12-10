import { describe, it, expect } from 'vitest'

import {
  bodyCarries,
  failureValue
} from '../src/components/workbench/compare/failure-value.js'
import {
  bodyLines,
  changedLines
} from '../src/components/workbench/compare/network-body.js'
import { siteOf } from '../src/components/workbench/compare/network-origin.js'

describe('failureValue', () => {
  it('reads the received string from a matcher message', () => {
    expect(
      failureValue({
        message:
          'expect(received).toMatch(expected)\n\nExpected pattern: /^.{6,}$/\nReceived string:  "playa"'
      })
    ).toBe('playa')
  })

  it('prefers the actual value the error carries', () => {
    expect(
      failureValue({ message: 'Received: "x"', actual: 'Welcome back' })
    ).toBe('Welcome back')
  })

  it('ignores a value too short or too common to point at one response', () => {
    expect(failureValue({ message: 'Received: 4' })).toBeUndefined()
    expect(failureValue({ message: 'Received: undefined' })).toBeUndefined()
    expect(failureValue({ actual: true })).toBeUndefined()
    expect(failureValue(undefined)).toBeUndefined()
  })
})

describe('bodyCarries', () => {
  it('finds a value as written or JSON-escaped', () => {
    expect(bodyCarries('{"password":"playa"}', 'playa')).toBe(true)
    expect(bodyCarries('{"name":"O\\"Neil"}', 'O"Neil')).toBe(true)
    expect(bodyCarries('{"password":"sunshine"}', 'playa')).toBe(false)
    expect(bodyCarries(undefined, 'playa')).toBe(false)
  })

  it('finds a URL whose slashes the body escapes', () => {
    expect(
      bodyCarries('{"next":"https:\\/\\/a.test\\/x"}', 'https://a.test/x')
    ).toBe(true)
  })

  it('does not find a value that runs on into the text around it', () => {
    expect(bodyCarries('<img width="1000">', '100')).toBe(false)
    expect(bodyCarries('{"version":"1.005"}', '1.00')).toBe(false)
    expect(bodyCarries('<a>Login</a>', 'Log')).toBe(false)
    expect(bodyCarries('{"count":100}', '100')).toBe(true)
    expect(bodyCarries('{"amount":-100}', '100')).toBe(false)
    expect(bodyCarries('{"amount":-100}', '-100')).toBe(true)
    expect(bodyCarries('Your password is abc12.', 'abc12')).toBe(true)
  })
})

describe('siteOf', () => {
  it('groups a host with its registrable domain', () => {
    expect(siteOf('api.randomuser.me')).toBe('randomuser.me')
    expect(siteOf('randomuser.me')).toBe('randomuser.me')
    expect(siteOf('cdn.shop.example.co.uk')).toBe('example.co.uk')
    expect(siteOf('127.0.0.1')).toBe('127.0.0.1')
    expect(siteOf('localhost')).toBe('localhost')
  })
})

describe('response bodies', () => {
  it('pretty-prints JSON so each field is a line', () => {
    expect(bodyLines('{"a":1,"b":"x"}')).toEqual([
      '{',
      '  "a": 1,',
      '  "b": "x"',
      '}'
    ])
    expect(bodyLines('plain text')).toEqual(['plain text'])
    expect(bodyLines(undefined)).toBeUndefined()
  })

  it('keeps every value as the server wrote it', () => {
    expect(
      bodyLines(
        '{"id":12345678901234567891,"n":1.10,"k":1,"k":2,"s":"a\\"b, c"}'
      )
    ).toEqual([
      '{',
      '  "id": 12345678901234567891,',
      '  "n": 1.10,',
      '  "k": 1,',
      '  "k": 2,',
      '  "s": "a\\"b, c"',
      '}'
    ])
    expect(bodyLines(' {"a":[],"b":{}} ')).toEqual([
      '{',
      '  "a": [],',
      '  "b": {}',
      '}'
    ])
  })

  it('marks a long line that differs only past what is shown', () => {
    const before = bodyLines(`${'x'.repeat(5000)}a`) ?? []
    const after = bodyLines(`${'x'.repeat(5000)}b`) ?? []
    expect([...changedLines(before, after)]).toEqual([0])
  })

  it('marks the lines one side has that the other does not', () => {
    const before = bodyLines('{"user":"a","password":"playa"}') ?? []
    const after = bodyLines('{"user":"a","password":"sunshine"}') ?? []
    expect([...changedLines(before, after)]).toEqual([2])
    expect([...changedLines(after, before)]).toEqual([2])
  })
})
