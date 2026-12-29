const BASE_URL = (
  process.env.DEVTOOLS_EXAMPLE_BASE_URL || 'https://the-internet.herokuapp.com'
).replace(/\/+$/, '')

describe('Checkboxes', function () {
  it('ticks the first box and unticks the second', async function (browser) {
    const first = '#checkboxes input:first-of-type'
    const second = '#checkboxes input:last-of-type'
    await browser.url(`${BASE_URL}/checkboxes`)
    await browser.waitForElementVisible('#checkboxes', 5000)
    await browser.click(first)
    await browser.click(second)
    browser.assert.selected(first)
    browser.assert.not.selected(second)
  })
})
