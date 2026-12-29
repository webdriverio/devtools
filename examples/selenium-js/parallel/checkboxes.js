import { strict as assert } from 'node:assert'
import { By } from 'selenium-webdriver'

import { BASE_URL, openBrowser } from './browser.js'

describe('Checkboxes', function () {
  let driver

  before(async function () {
    driver = await openBrowser()
  })

  after(() => driver?.quit())

  it('ticks both boxes', async function () {
    await driver.get(`${BASE_URL}/checkboxes`)
    for (const box of await driver.findElements(By.css('#checkboxes input'))) {
      if (!(await box.isSelected())) {
        await box.click()
      }
      assert.equal(await box.isSelected(), true)
    }
  })
})
