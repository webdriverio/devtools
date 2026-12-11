/**
 * The race example for @wdio/selenium-devtools (Mocha runner): a test that
 * fails in about half its runs because of the ORDER its page sees events in,
 * not the data. The racy site (examples/race-site) answers /user and /settings
 * after random delays. The greeting breaks when /settings answers first, the
 * welcome when the button is clicked before /user answers. With `recordOrder`,
 * Replay network in Compare replays a preserved run's answers in its order.
 *
 * Run from the repo root:  pnpm demo:selenium:race
 */

import { strict as assert } from 'node:assert'
import { Builder, By, until } from 'selenium-webdriver'
import chrome from 'selenium-webdriver/chrome.js'
import { DevTools } from '@wdio/selenium-devtools'
import { startRaceSite } from '../../race-site/server.mjs'

DevTools.configure({ mode: 'live', recordOrder: true })

const RACE_PORT = Number(process.env.RACE_PORT) || 4570
const BASE_URL = `http://127.0.0.1:${RACE_PORT}`

describe('Racy page', function () {
  let driver
  let site

  before(async function () {
    try {
      site = await startRaceSite(RACE_PORT)
    } catch (error) {
      // A dashboard rerun starts while the first run's site still serves.
      if (error.code !== 'EADDRINUSE') {
        throw error
      }
    }
    driver = await new Builder()
      .forBrowser('chrome')
      .setChromeOptions(
        new chrome.Options().addArguments(
          '--headless',
          '--window-size=1600,900'
        )
      )
      .build()
  })

  after(async function () {
    await driver?.quit()
    await site?.stop()
  })

  it('greets and welcomes the user', async function () {
    await driver.get(`${BASE_URL}/`)
    const button = await driver.findElement(By.css('#continue'))
    await driver.wait(until.elementIsEnabled(button), 10000)
    await button.click()
    const welcome = await driver.findElement(By.css('#welcome')).getText()
    const greeting = await driver.findElement(By.css('#greeting'))
    await driver.wait(async () => (await greeting.getText()) !== '', 10000)
    const text = await greeting.getText()

    assert.equal(welcome, 'Welcome, Ada')
    assert.equal(text, 'Hello Ada')
  })
})
