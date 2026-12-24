// On a small window the list opens over the page, and takes the keyboard with it.

import { emit, KBD } from '@/controller/keyboard.js'
import type { DevtoolsStudio } from '@components/studio/studio.js'

import { press } from './run.js'
import { settle } from '../support/mount.js'
import { shadow } from '../support/queries.js'
import { mountStudio } from './fixtures.js'

const opener = (studio: DevtoolsStudio) =>
  shadow<HTMLButtonElement>(studio, '.open-tree')!
const sheet = (studio: DevtoolsStudio) => shadow<HTMLElement>(studio, '.sheet')!
const inTree = (studio: DevtoolsStudio) =>
  Boolean(shadow(studio, '.tree')?.matches(':focus-within'))

describe('the studio on a small window', () => {
  before(() => browser.setWindowSize(700, 800))
  after(() => browser.setWindowSize(1400, 900))

  it('opens the list with the keyboard in it, and the page out of reach', async () => {
    const studio = await mountStudio()
    expect(opener(studio).getAttribute('aria-expanded')).toBe('false')
    opener(studio).focus()
    opener(studio).click()
    await browser.waitUntil(() => inTree(studio))
    expect(opener(studio).getAttribute('aria-expanded')).toBe('true')
    expect(sheet(studio).inert).toBe(true)

    press('Escape')
    await browser.waitUntil(
      () => studio.shadowRoot?.activeElement === opener(studio)
    )
    expect(sheet(studio).inert).toBe(false)
  })

  it('goes to the filter with its key', async () => {
    const studio = await mountStudio()
    emit(KBD.focusFilter)
    await browser.waitUntil(() => inTree(studio))
  })

  it('gives the page back when the window grows', async () => {
    const studio = await mountStudio()
    press('t')
    await browser.waitUntil(() => sheet(studio).inert)
    await browser.setWindowSize(1400, 900)
    await browser.waitUntil(() => !sheet(studio).inert)
    await settle(studio)
  })
})
