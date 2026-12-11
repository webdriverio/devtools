import { afterEach, describe, it, expect, vi } from 'vitest'
import { ORDER_MARK_EXPRESSION } from '@wdio/devtools-shared'

import {
  configureOrderRecording,
  marksCommand,
  readOrderMark,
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

describe('readOrderMark', () => {
  it("reads the page's place in its event order with one script call", async () => {
    const runScript = vi.fn(async () => ({ doc: 1_796_000_000_000, seq: 4 }))
    await expect(readOrderMark(runScript)).resolves.toEqual({
      doc: 1_796_000_000_000,
      seq: 4
    })
    expect(runScript).toHaveBeenCalledWith(ORDER_MARK_EXPRESSION)
  })

  it('says nothing when the page has no recorder or answers something else', async () => {
    await expect(readOrderMark(async () => null)).resolves.toBeUndefined()
    await expect(readOrderMark(async () => true)).resolves.toBeUndefined()
    await expect(
      readOrderMark(async () => ({ doc: 1, seq: 'x' }))
    ).resolves.toBeUndefined()
  })

  it('says nothing when the script call fails, and reports why', async () => {
    const onFailure = vi.fn()
    const failure = new Error('no such window')
    await expect(
      readOrderMark(async () => {
        throw failure
      }, onFailure)
    ).resolves.toBeUndefined()
    expect(onFailure).toHaveBeenCalledWith(failure)
  })
})

describe('marksCommand', () => {
  it('marks a command, but not one on an alert in any framework, which a page call would dismiss', () => {
    expect(marksCommand('click')).toBe(true)
    expect(marksCommand('getText')).toBe(true)
    for (const command of [
      'acceptAlert',
      'dismissAlert',
      'getAlertText',
      'sendAlertText',
      'setAlertText',
      'setAlertValue',
      'isAlertOpen'
    ]) {
      expect(marksCommand(command)).toBe(false)
    }
  })
})
