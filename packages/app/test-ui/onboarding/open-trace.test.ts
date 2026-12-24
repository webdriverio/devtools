import '@components/onboarding/open-trace.js'
import type { DevtoolsOpenTrace } from '@components/onboarding/open-trace.js'
import type { DevtoolsProgressButton } from '@components/progress-button.js'

import { mount } from '../support/mount.js'
import { shadow, text } from '../support/queries.js'

const mountLanding = (props?: Partial<DevtoolsOpenTrace>) =>
  mount<DevtoolsOpenTrace>('wdio-devtools-open-trace', props)

const opener = (el: DevtoolsOpenTrace) =>
  shadow<DevtoolsProgressButton>(el, 'wdio-devtools-progress-button')!
const button = (el: DevtoolsOpenTrace) =>
  shadow<HTMLElement>(opener(el), 'button')!

/** How many times a press asked for files. */
function countPicks(el: DevtoolsOpenTrace): () => number {
  let picks = 0
  el.input!.click = () => (picks += 1)
  return () => picks
}

describe('wdio-devtools-open-trace', () => {
  it('asks for files when its button is pressed', async () => {
    const el = await mountLanding()
    const picks = countPicks(el)

    button(el).click()

    expect(text(opener(el))).toContain('Open traces')
    expect(picks()).toBe(1)
  })

  it('asks for nothing more while what it asked for opens', async () => {
    const el = await mountLanding({ progress: { label: 'Unpacking…' } })
    const picks = countPicks(el)

    button(el).click()

    expect(picks()).toBe(0)
  })
})
