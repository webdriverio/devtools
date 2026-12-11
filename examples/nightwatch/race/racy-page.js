/**
 * The race example for @wdio/nightwatch-devtools: a test that fails in about
 * half its runs because of the ORDER its page sees events in, not the data.
 * The racy site (examples/race-site, started by ../nightwatch.race.conf.cjs)
 * answers /user and /settings after random delays. The greeting breaks when
 * /settings answers first, the welcome when the button is clicked before /user
 * answers. With `recordOrder`, Replay network in Compare replays a preserved
 * run's answers in its order.
 *
 * Run from the repo root:  pnpm demo:nightwatch:race
 */

describe('Racy page', function () {
  it('greets and welcomes the user', async function (browser) {
    await browser.url(browser.launchUrl)
    await browser.waitUntil(
      async () => (await browser.isEnabled('#continue')) === true,
      10000
    )
    await browser.click('#continue')
    const welcome = await browser.getText('#welcome')
    await browser.waitUntil(
      async () => (await browser.getText('#greeting')) !== '',
      10000
    )
    const greeting = await browser.getText('#greeting')

    browser.assert.equal(welcome, 'Welcome, Ada')
    browser.assert.equal(greeting, 'Hello Ada')
  })
})
