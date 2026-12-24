import { strict as assert } from 'node:assert'
import { By, until } from 'selenium-webdriver'

import { BASE_URL, openBrowser } from './browser.js'

describe('Login', function () {
  let driver

  before(async function () {
    driver = await openBrowser()
  })

  after(() => driver?.quit())

  async function logIn(password) {
    await driver.get(`${BASE_URL}/login`)
    await driver.findElement(By.id('username')).sendKeys('tomsmith')
    await driver.findElement(By.id('password')).sendKeys(password)
    await driver.findElement(By.css('button[type="submit"]')).click()
    const flash = await driver.wait(until.elementLocated(By.id('flash')), 5000)
    return flash.getText()
  }

  it('logs in', async function () {
    assert.match(
      await logIn('SuperSecretPassword!'),
      /You logged into a secure area/
    )
  })

  it('fails on purpose: expects a wrong password to be accepted', async function () {
    assert.match(
      await logIn('not-the-password'),
      /You logged into a secure area/
    )
  })
})
