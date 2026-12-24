import { $$, expect } from '@wdio/globals'

import Page from '../pageobjects/page.js'

describe('Checkboxes', () => {
  it('ticks both boxes', async () => {
    await new Page().open('checkboxes')
    for (const box of await $$('#checkboxes input')) {
      if (!(await box.isSelected())) {
        await box.click()
      }
      await expect(box).toBeSelected()
    }
  })
})
