// The Studio: the bar over the page, the panels beside it, and following a live run.

import { STUDIO_PANELS_KEY } from '@/controller/constants.js'
import { emit, KBD } from '@/controller/keyboard.js'
import type { DevtoolsStudio } from '@components/studio/studio.js'

import { COMMANDS, failing, FINISHED, going, passing, press } from './run.js'
import { settle } from '../support/mount.js'
import { shadow, shadowAll, text } from '../support/queries.js'
import {
  act,
  chip,
  current,
  mountStudio,
  named,
  registryOf
} from './fixtures.js'

const running = registryOf([passing, going], 'running')
const TABS = 'wdio-devtools-tabs'
const tabs = (studio: DevtoolsStudio) =>
  shadow<HTMLElement & { activeTab?: string }>(studio, TABS)!
const inspector = (studio: DevtoolsStudio) =>
  shadow<HTMLElement>(studio, '.inspector')!

describe('wdio-devtools-studio', () => {
  afterEach(() => localStorage.removeItem(STUDIO_PANELS_KEY))

  it('opens a finished run on what failed, with its error beside the page', async () => {
    const studio = await mountStudio()
    await browser.waitUntil(() => named(studio) === failing.title)

    expect(chip(studio)).toBe('failed')
    expect(current(studio)).toContain('click')
    await browser.waitUntil(
      () =>
        text(shadow(tabs(studio), '[role="tab"][aria-selected="true"]')) ===
        'Errors 1'
    )
  })

  it('goes from test to test by its buttons and by the arrow keys', async () => {
    const studio = await mountStudio()
    await browser.waitUntil(() => named(studio) === failing.title)

    press('ArrowUp')
    await browser.waitUntil(() => named(studio) === passing.title)
    expect(chip(studio)).toBe('passed')

    const [previous, next] = shadowAll<HTMLButtonElement>(
      studio,
      '.stepper button'
    )
    expect(previous.getAttribute('aria-disabled')).toBe('true')
    // It keeps the keyboard at the first test.
    previous.focus()
    previous.click()
    expect(studio.shadowRoot?.activeElement).toBe(previous)
    next.click()
    await browser.waitUntil(() => named(studio) === failing.title)
  })

  it('offers to rerun and compare only a test that failed', async () => {
    const studio = await mountStudio()
    await browser.waitUntil(() => named(studio) === failing.title)
    expect(act(studio, 'Rerun and compare')).toBeTruthy()
    expect(act(studio, 'Run again')).toBeTruthy()

    press('ArrowUp')
    await browser.waitUntil(() => named(studio) === passing.title)
    expect(act(studio, 'Rerun and compare')).toBeFalsy()
  })

  // Regression: the bar kept naming the test picked before.
  it('names a test that was picked and did nothing', async () => {
    const idle = {
      ...passing,
      uid: 'idle',
      title: 'never ran',
      state: 'skipped' as const
    }
    const studio = await mountStudio(
      COMMANDS,
      registryOf([passing, failing, idle])
    )
    await browser.waitUntil(() => named(studio) === failing.title)
    // The app keeps the choice, and hands it back.
    window.dispatchEvent(
      new CustomEvent('app-test-select', { detail: idle.uid })
    )
    studio.selectedTestUid = idle.uid
    await browser.waitUntil(() => named(studio) === idle.title)
    expect(chip(studio)).toBe('skipped')
  })

  it('has one button that runs a test and stops it, which keeps the keyboard', async () => {
    const studio = await mountStudio()
    const button = await browser.waitUntil(() => act(studio, 'Run again'))
    ;(button as HTMLElement).focus()
    studio.suites = running
    await browser.waitUntil(() => act(studio, 'Stop'))
    expect(studio.shadowRoot?.activeElement).toBe(act(studio, 'Stop'))
  })

  it('holds the list of traces, and what is said while none is on screen', async () => {
    const studio = await mountStudio([], [], {
      playerMode: true,
      hasTests: false,
      listed: true,
      empty: true
    })
    expect(shadow(studio, '.tree slot[name="tree"]')).not.toBeNull()
    expect(shadow(studio, '.sheet > slot[name="instead"]')).not.toBeNull()
    expect(shadow(studio, '.crumbs')).toBeNull()

    // Regression: a small window hides the list, and nothing here opened it.
    shadow(studio, '.sheet > .open-tree')!.click()
    await settle(studio)
    expect(shadow(studio, '.row')!.hasAttribute('data-tree-open')).toBe(true)
  })

  it('closes its panels, and remembers it', async () => {
    const studio = await mountStudio()
    expect(inspector(studio).hidden).toBe(false)
    press('p')
    await settle(studio)
    expect(inspector(studio).hidden).toBe(true)

    const later = await mountStudio()
    expect(inspector(later).hidden).toBe(true)
  })

  it('says it waits, until something runs', async () => {
    const studio = await mountStudio([], [])
    expect(text(shadow(studio, '.waiting span'))).toBe(
      'Waiting for the run to start'
    )

    studio.suites = running
    studio.commands = COMMANDS.slice(0, 3)
    await settle(studio)
    expect(shadow(studio, '.waiting')).toBeNull()
  })

  it('plays a trace by its timeline, and offers no run', async () => {
    const studio = await mountStudio(COMMANDS, FINISHED, {
      playerMode: true,
      hasTests: false
    })
    expect(shadow(studio, 'wdio-devtools-trace-timeline')).not.toBeNull()
    expect(shadowAll(studio, '.act')).toHaveLength(0)
  })

  describe('in a live run', () => {
    it('follows it from step to step, and ends on what failed', async () => {
      const studio = await mountStudio(COMMANDS.slice(0, 3), running)
      await browser.waitUntil(() => current(studio).includes('/login'))
      expect(chip(studio)).toBe('running')
      expect(act(studio, 'Stop')).toBeTruthy()

      studio.commands = COMMANDS.slice(0, 4)
      await browser.waitUntil(() => current(studio).includes('/secure'))

      studio.commands = COMMANDS
      studio.suites = FINISHED
      await browser.waitUntil(() => chip(studio) === 'failed')
      expect(current(studio)).toContain('click')
    })

    it('stays on the step one went to, whatever comes in', async () => {
      const studio = await mountStudio(COMMANDS.slice(0, 4), running)
      await browser.waitUntil(() => current(studio).includes('/secure'))
      // The app sends this one, for every layout.
      emit(KBD.step, { dir: -1 })
      await browser.waitUntil(() => current(studio).includes('/login'))

      studio.commands = COMMANDS
      await settle(studio)
      expect(current(studio)).toContain('/login')
    })

    // Regression: the bar over the page went blank until the rerun's first step.
    it('names the test that is run again before it did anything', async () => {
      const studio = await mountStudio()
      await browser.waitUntil(() => named(studio) === failing.title)
      studio.selectedTestUid = failing.uid
      studio.commands = COMMANDS.slice(0, 2)
      studio.suites = running
      await settle(studio)
      expect(named(studio)).toBe(failing.title)
      expect(chip(studio)).toBe('running')
    })
  })
})
