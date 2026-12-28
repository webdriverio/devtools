import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'

import {
  asCurl,
  asFetch,
  lacksBody
} from '../src/components/workbench/network/copy-request.js'

const request = (overrides: Partial<NetworkRequest> = {}): NetworkRequest => ({
  id: 'r',
  url: 'http://app.test/api/orders?ids[]=1',
  method: 'GET',
  type: 'fetch',
  timestamp: 1,
  startTime: 1,
  ...overrides
})

/** The arguments a shell makes of the copied command, with a function standing in for the program. */
const argsOf = (command: string) =>
  execFileSync('/bin/sh', ['-c', `curl() { printf '%s\\0' "$@"; }; ${command}`])
    .toString()
    .split('\0')
    .slice(0, -1)

describe('asCurl', () => {
  it('sends a plain read with its headers', () => {
    expect(
      argsOf(asCurl(request({ requestHeaders: { accept: 'text/html' } })))
    ).toEqual([
      '--globoff',
      '--url',
      'http://app.test/api/orders?ids[]=1',
      '--header',
      'accept: text/html',
      '--compressed'
    ])
  })

  it('names the method only where the body does not imply it', () => {
    const post = request({ method: 'POST', requestBody: '{}' })

    expect(argsOf(asCurl(post))).not.toContain('--request')
    expect(argsOf(asCurl({ ...post, method: 'PUT' }))).toContain('PUT')
    expect(argsOf(asCurl(request({ method: 'DELETE' })))).toContain('DELETE')
  })

  it('passes on what the page sent as text, never as shell', () => {
    const hostile = 'it\'s $(echo no) `echo no` "x" \\ ; echo no'
    const args = argsOf(
      asCurl(
        request({
          method: 'POST',
          url: "http://app.test/'$(echo no)'",
          requestHeaders: { 'x-name': hostile },
          requestBody: hostile
        })
      )
    )

    expect(args).toContain(hostile)
    expect(args).toContain(`x-name: ${hostile}`)
    expect(args).toContain("http://app.test/'$(echo no)'")
  })

  it('leaves out what the sender sets and what is no header at all', () => {
    const args = argsOf(
      asCurl(
        request({
          requestHeaders: {
            ':authority': 'app.test',
            Host: 'app.test',
            'Content-Length': '3',
            'x-empty': '',
            'x-split': 'a\r\nb'
          }
        })
      )
    )

    expect(args.filter((_, i) => args[i - 1] === '--header')).toEqual([
      'x-empty;',
      'x-split: a b'
    ])
  })
})

describe('asFetch', () => {
  it('is a call with the same method, headers and body', () => {
    const body = '{"a":"</script>"}'
    const headers = { 'content-type': 'application/json' }
    const code = asFetch(
      request({ method: 'POST', requestHeaders: headers, requestBody: body })
    )
    const init = code.slice(code.indexOf(', ') + 2, -1)

    expect(code).toContain('fetch("http://app.test/api/orders?ids[]=1", ')
    expect(JSON.parse(init)).toEqual({ method: 'POST', headers, body })
  })

  it("asks for the browser's cookies when the request had some", () => {
    expect(asFetch(request({ requestHeaders: { Cookie: 'a=1' } }))).toContain(
      '"credentials": "include"'
    )
    expect(asFetch(request())).not.toContain('credentials')
  })
})

describe('lacksBody', () => {
  it('holds for a write whose body was not kept, not for a read', () => {
    expect(lacksBody(request({ method: 'POST' }))).toBe(true)
    expect(lacksBody(request({ method: 'POST', requestBody: '' }))).toBe(false)
    expect(lacksBody(request())).toBe(false)
  })
})
