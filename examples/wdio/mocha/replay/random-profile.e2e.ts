import { $, browser, expect } from '@wdio/globals'

// A test that fails about one run in four, only because of the data the server
// sends. randomuser.me's profile card loads a random user with an XHR to
// https://randomuser.me/api/, and about a quarter of those users have a
// password shorter than six characters. The test assumes every user has a
// six-character password, as a test written against the data its author
// happened to see does. How to read its reruns: examples/README.md.
describe('Random profile card', () => {
  it('shows a password of at least six characters', async () => {
    await browser.url('https://randomuser.me/')
    const passwordItem = $('li[data-label="pass"]')
    // The card holds "..." until the user's XHR answers.
    await browser.waitUntil(
      async () => (await passwordItem.getAttribute('data-value')) !== '...',
      { timeoutMsg: 'the profile card never received its user' }
    )
    await passwordItem.moveTo()
    await expect($('#user_title')).toHaveText('My password is')
    // An element matcher, so the Actions list shows the check and the password
    // it read whether it passes or fails; the text is final, so no retrying.
    await expect($('#user_value')).toHaveText(/^.{6,}$/, { wait: 0 })
  })
})
