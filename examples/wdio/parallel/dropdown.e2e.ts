import { $, expect } from '@wdio/globals'

import Page from '../pageobjects/page.js'

describe('Dropdown', () => {
  for (const option of ['Option 1', 'Option 2']) {
    it(`picks ${option}`, async () => {
      await new Page().open('dropdown')
      await $('#dropdown').selectByVisibleText(option)
      await expect($('#dropdown option:checked')).toHaveText(option)
    })
  }
})
