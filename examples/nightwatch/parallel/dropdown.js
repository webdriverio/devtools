const BASE_URL = (
  process.env.DEVTOOLS_EXAMPLE_BASE_URL || 'https://the-internet.herokuapp.com'
).replace(/\/+$/, '')

describe('Dropdown', function () {
  for (const option of ['1', '2']) {
    it(`picks option ${option}`, async function (browser) {
      await browser.url(`${BASE_URL}/dropdown`)
      await browser.waitForElementVisible('#dropdown', 5000)
      await browser.click(`#dropdown option[value="${option}"]`)
      browser.assert.valueEquals('#dropdown', option)
    })
  }
})
