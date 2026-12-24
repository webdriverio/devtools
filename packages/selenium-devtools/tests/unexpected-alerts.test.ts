import { describe, expect, it } from 'vitest'

import { ensureBidiCapability } from '../src/bidi.js'
import { noteTypedIntoElement } from '../src/helpers/typed-input.js'
import { asCapture } from '../src/row-shots.js'
import { noteAlertSession } from '../src/unexpected-alerts.js'

class Command {
  constructor(readonly name: string) {}
}

/** A driver on a page whose alert fails every command until it is dismissed. */
function driverWithAlert(own: Record<string, unknown> = {}) {
  const sent: string[] = []
  let open = true
  const proto = {
    async execute({ name }: Command) {
      sent.push(name)
      if (name === 'dismissAlert') {
        open = false
      } else if (open) {
        throw Object.assign(new Error('unexpected alert open'), {
          name: 'UnexpectedAlertOpenError'
        })
      }
    }
  }
  const caps = new Map(Object.entries(own))
  const builder = { getCapabilities: () => caps }
  const session = {}
  const driver = Object.assign(Object.create(proto) as typeof proto, {
    getSession: async () => session
  })
  ensureBidiCapability(builder)
  noteAlertSession(builder, driver)
  return { driver, sent }
}

describe('an alert the test did not expect', () => {
  it('fails the command it meets, and no command after it', async () => {
    const { driver, sent } = driverWithAlert()
    await expect(driver.execute(new Command('getTitle'))).rejects.toThrow(
      'unexpected alert open'
    )
    await driver.execute(new Command('get'))
    expect(sent).toEqual(['getTitle', 'dismissAlert', 'get'])
  })

  it('stays open when the test chose so itself', async () => {
    const { driver, sent } = driverWithAlert({
      unhandledPromptBehavior: 'ignore'
    })
    await expect(driver.execute(new Command('getTitle'))).rejects.toThrow()
    expect(sent).toEqual(['getTitle'])
  })

  it("is left to the test when it fails one of the plugin's own calls", async () => {
    const { driver, sent } = driverWithAlert()
    await expect(
      asCapture(() => driver.execute(new Command('executeScript')))
    ).rejects.toThrow()
    expect(sent).toEqual(['executeScript'])
  })

  // Regression: reading the field's type for masking dismissed the alert, so the typing after it passed.
  it('fails the typing it meets, not the read of the field before it', async () => {
    const { driver, sent } = driverWithAlert()
    const field = {
      getProperty: () => driver.execute(new Command('getElementProperty'))
    }
    await noteTypedIntoElement(field, ['tomsmith'], false)
    await expect(
      driver.execute(new Command('sendKeysToElement'))
    ).rejects.toThrow('unexpected alert open')
    expect(sent).toEqual([
      'getElementProperty',
      'sendKeysToElement',
      'dismissAlert'
    ])
  })
})
