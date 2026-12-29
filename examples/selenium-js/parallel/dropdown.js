import { strict as assert } from 'node:assert'
import { By } from 'selenium-webdriver'

import { BASE_URL, openBrowser } from './browser.js'

describe('Dropdown', function () {
  let driver

  before(async function () {
    driver = await openBrowser()
  })

  after(() => driver?.quit())

  for (const option of ['1', '2']) {
    it(`picks option ${option}`, async function () {
      await driver.get(`${BASE_URL}/dropdown`)
      const dropdown = await driver.findElement(By.id('dropdown'))
      await dropdown.findElement(By.css(`option[value="${option}"]`)).click()
      assert.equal(await dropdown.getAttribute('value'), option)
    })
  }
})
