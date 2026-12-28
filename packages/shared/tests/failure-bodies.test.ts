import { describe, expect, it } from 'vitest'

import {
  requestsWorthReading,
  type CommandLog,
  type NetworkRequest
} from '../src/index.js'

const failed: CommandLog = { command: 'click', args: [], timestamp: 1000 }

const request = (overrides: Partial<NetworkRequest>): NetworkRequest => ({
  id: 'r',
  url: 'http://app.test/api',
  method: 'GET',
  type: 'fetch',
  status: 200,
  timestamp: 500,
  startTime: 0,
  responseHeaders: { 'Content-Type': 'application/json' },
  ...overrides
})

const read = (...requests: NetworkRequest[]) =>
  requestsWorthReading(requests, failed).map(({ id }) => id)

describe('requestsWorthReading', () => {
  it('names what carries data or failed, and nothing else', () => {
    const responseHeaders = { 'content-type': 'image/png' }

    expect(
      read(
        request({ id: 'json' }),
        request({ id: 'image', responseHeaders }),
        request({ id: 'missing', responseHeaders, status: 404 })
      )
    ).toEqual(['json', 'missing'])
  })

  it('leaves out what started after the failure and what is too large', () => {
    expect(
      read(
        request({ id: 'late', timestamp: 1001 }),
        request({ id: 'huge', size: 600_000 })
      )
    ).toEqual([])
  })

  it('names only the last ones of a long run', () => {
    const many = Array.from({ length: 100 }, (_, i) => request({ id: `${i}` }))

    expect(read(...many)).toHaveLength(40)
    expect(read(...many)[0]).toBe('60')
  })
})
