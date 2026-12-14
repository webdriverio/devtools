import { $, browser, expect } from '@wdio/globals'

// A test that fails in about half its runs because of the ORDER its page sees
// events in, not the data: the racy site (examples/race-site) answers /user and
// /settings after random delays. The greeting breaks when /settings answers
// first, the welcome when the button is clicked before /user answers. Network
// replay answers with the recorded bodies, not in the recorded order; see
// examples/README.md.
describe('Racy page', () => {
  it('greets and welcomes the user', async () => {
    await browser.url('/')
    await $('#continue').waitForEnabled()
    await $('#continue').click()
    const welcome = await $('#welcome').getText()
    await browser.waitUntil(async () => (await $('#greeting').getText()) !== '')
    const greeting = await $('#greeting').getText()

    expect(welcome).toBe('Welcome, Ada')
    expect(greeting).toBe('Hello Ada')
  })
})
