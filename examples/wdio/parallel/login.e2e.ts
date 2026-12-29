import { expect } from '@wdio/globals'

import LoginPage from '../pageobjects/login.page.js'
import SecurePage from '../pageobjects/secure.page.js'

describe('Login', () => {
  it('logs in', async () => {
    await LoginPage.open()
    await LoginPage.login('tomsmith', 'SuperSecretPassword!')
    await expect(SecurePage.flashAlert).toHaveText(
      expect.stringContaining('You logged into a secure area!')
    )
  })

  it('fails on purpose: expects a wrong password to be accepted', async () => {
    await LoginPage.open()
    await LoginPage.login('tomsmith', 'not-the-password')
    await expect(SecurePage.flashAlert).toHaveText(
      expect.stringContaining('You logged into a secure area!')
    )
  })
})
