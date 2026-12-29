const BASE_URL = (
  process.env.DEVTOOLS_EXAMPLE_BASE_URL || 'https://the-internet.herokuapp.com'
).replace(/\/+$/, '')

async function logIn(browser, password) {
  await browser.url(`${BASE_URL}/login`)
  await browser.waitForElementVisible('#username', 5000)
  await browser.setValue('#username', 'tomsmith')
  await browser.setValue('#password', password)
  await browser.click('button[type="submit"]')
  await browser.waitForElementVisible('#flash', 5000)
}

describe('Login', function () {
  it('logs in', async function (browser) {
    await logIn(browser, 'SuperSecretPassword!')
    browser.assert.textContains('#flash', 'You logged into a secure area')
  })

  it('fails on purpose: expects a wrong password to be accepted', async function (browser) {
    await logIn(browser, 'not-the-password')
    browser.assert.textContains('#flash', 'You logged into a secure area')
  })
})
