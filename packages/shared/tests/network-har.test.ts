import { describe, expect, it } from 'vitest'

import {
  headerContentType,
  headerValue,
  networkRequestsToHarFile,
  networkRequestToHar,
  type NetworkRequest
} from '../src/index.js'

const request = (overrides: Partial<NetworkRequest> = {}): NetworkRequest => ({
  id: '1',
  url: 'http://app.test/api?q=a',
  method: 'POST',
  type: 'fetch',
  status: 200,
  timestamp: 1_700_000_000_000,
  startTime: 0,
  endTime: 12,
  requestHeaders: { 'Content-Type': 'application/json' },
  ...overrides
})

describe('networkRequestsToHarFile', () => {
  it('is a HAR 1.2 log with one entry per request', () => {
    const { log } = networkRequestsToHarFile([request(), request({ id: '2' })])

    expect(log.version).toBe('1.2')
    expect(log.entries).toHaveLength(2)
    expect(log.entries[0]).toMatchObject({
      startedDateTime: '2023-11-14T22:13:20.000Z',
      time: 12,
      request: { method: 'POST', queryString: [{ name: 'q', value: 'a' }] },
      response: { status: 200 }
    })
  })

  it('holds what was sent, and the whole answer however long', () => {
    const responseBody = 'é'.repeat(20_000)
    const [entry] = networkRequestsToHarFile([
      request({ requestBody: '{"a":1}', responseBody })
    ]).log.entries

    expect(entry.request.postData).toEqual({
      mimeType: 'application/json',
      text: '{"a":1}'
    })
    expect(entry.response.content.text).toBe(responseBody)
  })
})

describe('networkRequestToHar', () => {
  it('leaves what was sent and a long answer out of a trace', () => {
    const { snapshot } = networkRequestToHar(
      // Under the limit in characters, over it in bytes.
      request({ requestBody: 'secret', responseBody: 'é'.repeat(5000) }),
      { bodySha1: 'abc' }
    )

    expect(snapshot.request.postData).toBeUndefined()
    expect(snapshot.response.content.text).toBeUndefined()
    expect(snapshot.response.content._sha1).toBe('abc')
  })
})

describe('header lookups', () => {
  it('match a name in any case', () => {
    expect(headerValue({ 'X-Id': '7' }, 'x-id')).toBe('7')
    expect(headerValue(undefined, 'x-id')).toBeUndefined()
    expect(headerContentType({ 'CONTENT-TYPE': 'text/css' })).toBe('text/css')
    expect(headerContentType({})).toBe('')
  })
})
