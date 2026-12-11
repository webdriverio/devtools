import { browser as globalBrowser, expect } from '@wdio/globals'

import { BASE_URL } from '../../pageobjects/page.js'

// The global is typed as a single Browser; under a multiremote config it is the MultiRemoteBrowser.
const browser = globalBrowser as unknown as WebdriverIO.MultiRemoteBrowser

describe('Multiremote', () => {
  it('drives each instance on its own', async () => {
    const shopper = browser.getInstance('shopper')
    const admin = browser.getInstance('admin')

    await shopper.url(`${BASE_URL}/login`)
    await shopper.$('#username').setValue('tomsmith')
    await shopper.$('#password').setValue('SuperSecretPassword!')
    await shopper.$('button[type="submit"]').click()

    await admin.url(`${BASE_URL}/login`)
    await admin.$('#username').setValue('foobar')
    await admin.$('#password').setValue('barfoo')
    await admin.$('button[type="submit"]').click()

    await expect(shopper.$('#flash')).toHaveText(
      expect.stringContaining('You logged into a secure area!')
    )
    await expect(admin.$('#flash')).toHaveText(
      expect.stringContaining('Your username is invalid!')
    )
  })

  it('asserts both instances at once, and a value one of them read', async () => {
    const shopper = browser.getInstance('shopper')
    const admin = browser.getInstance('admin')
    await shopper.url(BASE_URL)
    await admin.url(`${BASE_URL}/login`)

    await Promise.all([
      expect(shopper.$('h1')).toHaveText('Welcome to the-internet'),
      expect(admin.$('h2')).toHaveText('Login Page')
    ])

    const heading = await admin.$('h2').getText()
    expect(heading).toBe('Login Page')
  })

  it('drives both instances through the top-level browser', async () => {
    await browser.url(`${BASE_URL}/login`)
    const titles = (await browser.getTitle()) as unknown as string[]
    expect(titles).toHaveLength(2)
  })
})
