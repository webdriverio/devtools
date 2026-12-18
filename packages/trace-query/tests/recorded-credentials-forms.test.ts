import { describe, expect, it } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'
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
})
