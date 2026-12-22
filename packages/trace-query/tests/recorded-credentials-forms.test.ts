import { describe, expect, it } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'
import {
  MAX_RECORDED_CREDENTIAL_CHARS,
  MAX_RECORDED_CREDENTIALS
} from '../src/constants.js'
import { recordedCredentials } from '../src/recorded-credentials.js'

function request(headers: Record<string, string>): NetworkRequest {
  return {
    id: '1',
    url: 'https://site.test/',
    method: 'GET',
    type: 'fetch',
    timestamp: 1,
    startTime: 1,
    requestHeaders: headers
  }
}

describe('recordedCredentials', () => {
  it('leaves out a token too short, or made only of letters, to be a credential', () => {
    expect(
      recordedCredentials([request({ Authorization: 'Bearer test' })])
    ).toEqual(['Bearer test'])
    expect(
      recordedCredentials([request({ Authorization: 'Bearer undefined' })])
    ).toEqual(['Bearer undefined'])
    expect(
      recordedCredentials([
        request({ Cookie: 'consent=accepted; v=undefined' })
      ])
    ).toEqual([])
  })

  it('takes each cookie of a Set-Cookie joined with commas, and a quoted value without its quotes too', () => {
    expect(
      recordedCredentials([
        request({
          'Set-Cookie':
            'a=AAAA1111AA; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT, b=BBBB2222BB; HttpOnly',
          Cookie: 'sid="abcdef123456"'
        })
      ]).sort()
    ).toEqual(['"abcdef123456"', 'AAAA1111AA', 'BBBB2222BB', 'abcdef123456'])
  })

  it('takes a Basic credential decoded, and its password alone', () => {
    const encoded = btoa('tomsmith:Secret-Pass-9')
    expect(
      recordedCredentials([request({ Authorization: `Basic ${encoded}` })])
    ).toEqual(
      expect.arrayContaining([
        `Basic ${encoded}`,
        encoded,
        'tomsmith:Secret-Pass-9',
        'Secret-Pass-9'
      ])
    )
  })

  it('takes a Basic password that is not ASCII as the text it encodes, not only its bytes', () => {
    const encoded = Buffer.from('admin:pässwort-geheim').toString('base64')
    expect(
      recordedCredentials([request({ Authorization: `Basic ${encoded}` })])
    ).toEqual(
      expect.arrayContaining(['admin:pässwort-geheim', 'pässwort-geheim'])
    )
  })

  it(`refuses a trace with more than ${MAX_RECORDED_CREDENTIALS} different credentials rather than mask only some`, () => {
    const cookies = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        request({ Cookie: `session=rotating-${index}` })
      )
    expect(recordedCredentials(cookies(MAX_RECORDED_CREDENTIALS))).toHaveLength(
      MAX_RECORDED_CREDENTIALS
    )
    expect(() =>
      recordedCredentials(cookies(MAX_RECORDED_CREDENTIALS + 1))
    ).toThrow(/redact: false/)
  })

  it(`refuses a trace whose credentials hold more than ${MAX_RECORDED_CREDENTIAL_CHARS} characters in all`, () => {
    const long = (word: string) =>
      request({
        Cookie: `session=${word}-`.padEnd(
          MAX_RECORDED_CREDENTIAL_CHARS / 2 + 8,
          word
        )
      })
    expect(() =>
      recordedCredentials([long('first'), long('second'), long('third')])
    ).toThrow(/redact: false/)
  })
})
