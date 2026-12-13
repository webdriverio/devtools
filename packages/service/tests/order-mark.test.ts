import { describe, it, expect, vi } from 'vitest'
import { ORDER_MARK_EXPRESSION } from '@wdio/devtools-shared'

import { marksCommand, readOrderMark } from '../src/order-mark.js'

const browserAnswering = (answer: unknown) =>
  ({
    execute: vi.fn(async () => {
      if (answer instanceof Error) {
        throw answer
      }
      return answer
    })
  }) as unknown as WebdriverIO.Browser

describe('readOrderMark', () => {
  it("reads the page's place in its event order with one page call", async () => {
    const browser = browserAnswering({ doc: 1_796_000_000_000, seq: 4 })
    await expect(readOrderMark(browser)).resolves.toEqual({
      doc: 1_796_000_000_000,
      seq: 4
    })
    expect(browser.execute).toHaveBeenCalledWith(ORDER_MARK_EXPRESSION)
  })

  it('says nothing when the page has no recorder or answers something else', async () => {
    await expect(readOrderMark(browserAnswering(null))).resolves.toBeUndefined()
    await expect(readOrderMark(browserAnswering(true))).resolves.toBeUndefined()
  })

  it('says nothing when the page call fails, as on a closed window', async () => {
    await expect(
      readOrderMark(browserAnswering(new Error('no such window')))
    ).resolves.toBeUndefined()
  })
})

describe('marksCommand', () => {
  it('marks a command, but not one on an alert, which a page call would dismiss', () => {
    expect(marksCommand('click')).toBe(true)
    for (const command of [
      'acceptAlert',
      'dismissAlert',
      'getAlertText',
      'sendAlertText',
      'isAlertOpen'
    ]) {
      expect(marksCommand(command)).toBe(false)
    }
  })
})
