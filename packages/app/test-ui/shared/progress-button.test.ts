import '@components/progress-button.js'
import type {
  ButtonProgress,
  DevtoolsProgressButton
} from '@components/progress-button.js'

import { mount, settle } from '../support/mount.js'
import { shadow, text } from '../support/queries.js'

const AT_REST = { width: 140, height: 38 }
const BAR = { width: 300, height: 6 }

async function mountButton(): Promise<DevtoolsProgressButton> {
  const el = await mount<DevtoolsProgressButton>(
    'wdio-devtools-progress-button'
  )
  const vars = {
    '--button-width': `${AT_REST.width}px`,
    '--button-height': `${AT_REST.height}px`,
    '--button-fill': 'rgb(20, 20, 20)',
    '--bar-width': `${BAR.width}px`
  }
  Object.entries(vars).forEach((entry) => el.style.setProperty(...entry))
  el.textContent = 'Open traces'
  await settle(el)
  return el
}

async function tell(
  el: DevtoolsProgressButton,
  progress?: ButtonProgress
): Promise<void> {
  el.progress = progress
  await settle(el)
}

const button = (el: DevtoolsProgressButton) =>
  shadow<HTMLElement>(el, 'button')!

const becomes = (el: DevtoolsProgressButton, size: typeof BAR) =>
  browser.waitUntil(() => {
    const { width, height } = button(el).getBoundingClientRect()
    return (
      Math.abs(width - size.width) < 1 && Math.abs(height - size.height) < 1
    )
  })

const filled = (el: DevtoolsProgressButton) =>
  shadow<HTMLElement>(el, '.bar')?.style.getPropertyValue('--share')

describe('wdio-devtools-progress-button', () => {
  it('flattens into a bar that fills, and stands up as a button when it is done', async () => {
    const el = await mountButton()
    await becomes(el, AT_REST)

    await tell(el, { label: 'Unpacking the archive…', share: 0.4 })
    await becomes(el, BAR)
    expect(filled(el)).toBe('0.4')
    expect(text(shadow(el, '.share'))).toBe('40%')

    await tell(el, { label: 'Opened', share: 1, done: true })
    await tell(el)
    expect(el.dataset.stage).toBe('busy')
    await browser.waitUntil(() => el.dataset.stage === 'done')
    await becomes(el, AT_REST)
    await browser.waitUntil(() => el.dataset.stage === 'rest')
  })

  it('is a button again at once when what it asked for failed', async () => {
    const el = await mountButton()
    await tell(el, { label: 'Unpacking the archive…', share: 0.4 })

    await tell(el)

    expect(el.dataset.stage).toBe('rest')
    expect(button(el).getAttribute('aria-disabled')).toBe('false')
  })

  it('leaves the bar where it was, with no number, over a step nobody can measure', async () => {
    const el = await mountButton()
    await tell(el, { label: 'Reading the file…' })
    expect(text(shadow(el, '.share'))).toBe('0%')

    await tell(el, { label: 'Unpacking the archive…', share: 1 })
    await tell(el, { label: 'Building the timeline…' })

    expect(filled(el)).toBe('1')
    expect(text(shadow(el, '.share'))).toBe('')
    expect(shadow(el, '[data-unmeasured]')).toBeTruthy()
  })

  it('starts the next bar empty', async () => {
    const el = await mountButton()
    await tell(el, { label: 'Opened', share: 1, done: true })
    await tell(el)

    await tell(el, { label: 'Reading the file…' })

    expect(filled(el)).toBe('0')
  })

  it('says each step, and hears no press while it is a bar', async () => {
    const el = await mountButton()
    let presses = 0
    el.addEventListener('click', () => (presses += 1))
    button(el).click()
    expect(presses).toBe(1)

    await tell(el, { label: 'Unpacking the archive…', share: 0.4 })
    button(el).click()

    expect(presses).toBe(1)
    expect(text(shadow(el, '[role="status"]'))).toBe('Unpacking the archive…')
    expect(button(el).getAttribute('aria-disabled')).toBe('true')
  })
})
