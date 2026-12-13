import { afterEach, describe, it, expect } from 'vitest'

import {
  configureOrderRecording,
  recordsOrder,
  withOrderRecording
} from '../src/order-recording.js'

afterEach(() => configureOrderRecording(false))

describe('order recording switch', () => {
  it('leaves the collector source alone unless the run records order', () => {
    expect(recordsOrder()).toBe(false)
    expect(withOrderRecording('SOURCE')).toBe('SOURCE')
  })

  it('switches the page recorder on ahead of the source when the run records order', () => {
    configureOrderRecording(true)
    expect(recordsOrder()).toBe(true)
    expect(withOrderRecording('SOURCE')).toBe(
      'var __wdioRecordOrder = true;\nSOURCE'
    )
  })

  it('treats a missing option as off', () => {
    configureOrderRecording(true)
    configureOrderRecording(undefined)
    expect(recordsOrder()).toBe(false)
  })
})
