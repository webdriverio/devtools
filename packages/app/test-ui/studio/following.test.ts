// Which step the studio is on: as a run goes on and ends, as one is picked, and as it plays.
// How a run becomes steps is `tests/studio-story.test.ts`.

import type { DevtoolsStudio } from '@components/studio/studio.js'
import type { StudioTransport } from '@components/studio/transport.js'

import { settle } from '../support/mount.js'
import { shadow, text } from '../support/queries.js'
import { current, mountStudio, registryOf } from './fixtures.js'
import { preservedAttempt } from './panels-fixtures.js'
import {
  COMMANDS,
  failing,
  FINISHED,
  frames,
  going,
  passing,
  press,
  shownCommands,
  step,
  suite
} from './run.js'

const playing = (studio: DevtoolsStudio) =>
  shadow<StudioTransport>(studio, 'wdio-devtools-transport')!.playing
const RUNNING = registryOf([passing, going], 'running')

describe('the step the studio is on', () => {
  it('tells every panel the failure a finished run opens on', async () => {
    const shown = shownCommands()
    const studio = await mountStudio()
    await browser.waitUntil(() => current(studio).startsWith('click'))
    shown.stop()
    expect(shown.names).toEqual(['click'])
  })

  // Regression: Nightwatch tells a failed assertion after its test has ended, and the view had settled on the step before it.
  it('goes on to a failure that is told after the run has ended', async () => {
    const studio = await mountStudio(COMMANDS.slice(0, 4), RUNNING)
    await browser.waitUntil(() => current(studio).startsWith('url'))

    studio.suites = FINISHED
    await settle(studio)
    studio.commands = COMMANDS
    await browser.waitUntil(() => current(studio).startsWith('click'))
  })

  // Regression: between two tests nothing runs, and the view went back to the first failure each time.
  it('stays where it is between two tests', async () => {
    const own = COMMANDS.slice(2)
    const studio = await mountStudio(
      own,
      registryOf([failing, { ...going, uid: 'next' }], 'running')
    )
    studio.commands = [...own, step(9, 'next', { command: 'getText' })]
    await browser.waitUntil(() => current(studio) === 'getText')

    const shown = shownCommands()
    studio.suites = registryOf(
      [failing, { ...passing, uid: 'next' }],
      'running'
    )
    await settle(studio)
    await frames(3)
    shown.stop()
    expect(current(studio)).toBe('getText')
    expect(shown.names).toEqual([])
  })

  // Regression: Compare went away with the suite's selection, and could not be got back.
  it('leaves a suite selected whose preserved run is compared', async () => {
    const studio = await mountStudio(COMMANDS, FINISHED, {
      baselines: new Map([[suite.uid, preservedAttempt()]]),
      selectedTestUid: suite.uid
    })
    const selected: string[] = []
    const listener = (event: CustomEvent<string>) => {
      selected.push(event.detail)
    }
    window.addEventListener('app-test-select', listener)
    try {
      window.dispatchEvent(
        new CustomEvent('app-test-select', { detail: suite.uid })
      )
      await settle(studio)
      expect(current(studio)).toContain('click')

      // The rerun clears the last run's commands, and is followed from there.
      studio.commands = []
      studio.suites = RUNNING
      await settle(studio)
      studio.commands = COMMANDS
      await settle(studio)
      studio.suites = FINISHED
      await browser.waitUntil(() => current(studio).startsWith('click'))
      await frames(3)
      expect(selected).toEqual([suite.uid])
    } finally {
      window.removeEventListener('app-test-select', listener)
    }
  })

  // Regression: only the view followed the run, so the panels opened on nothing.
  it('tells every panel where a run that passed ended', async () => {
    const run = { ...going, uid: passing.uid, title: passing.title }
    const studio = await mountStudio(
      COMMANDS.slice(0, 1),
      registryOf([run], 'running')
    )
    const shown = shownCommands()
    studio.commands = COMMANDS.slice(0, 2)
    await browser.waitUntil(() => current(studio) === 'getTitle')
    expect(shown.names).toEqual([])

    studio.suites = registryOf([passing])
    await browser.waitUntil(() => shown.names.length > 0)
    // Nightwatch tells its last assertion after the test has ended.
    studio.commands = [
      ...COMMANDS.slice(0, 2),
      step(3, passing.uid, { command: 'assert.titleContains' })
    ]
    await browser.waitUntil(() => shown.names.length > 1)
    shown.stop()
    expect(shown.names).toEqual(['getTitle', 'assert.titleContains'])
  })

  it('is followed from the start of a run, whatever was picked in the one before', async () => {
    const studio = await mountStudio()
    await browser.waitUntil(() => current(studio).startsWith('click'))
    press('ArrowUp')
    await settle(studio)

    studio.commands = []
    studio.suites = registryOf([going])
    await settle(studio)
    studio.commands = [step(20, going.uid, { command: 'getUrl' })]
    await browser.waitUntil(() => current(studio) === 'getUrl')
  })

  // Regression: the playback went away for a moment as a run started, and the page moved down and up again.
  it('keeps the page in its place while a run that starts has no steps', async () => {
    const studio = await mountStudio()
    await browser.waitUntil(() => current(studio).startsWith('click'))
    const page = shadow<HTMLElement>(studio, 'wdio-devtools-browser')!
    const height = page.offsetHeight
    studio.commands = []
    studio.suites = registryOf([going], 'running')
    await settle(studio)
    expect(page.offsetHeight).toBe(height)
    const deck = shadow<HTMLElement>(studio, '.deck')!
    expect(getComputedStyle(deck).visibility).toBe('hidden')
  })

  it('is the first of a test that is picked in the list', async () => {
    const studio = await mountStudio()
    await browser.waitUntil(() => current(studio).startsWith('click'))
    studio.dispatchEvent(
      new CustomEvent('app-test-select', {
        detail: passing.uid,
        bubbles: true,
        composed: true
      })
    )
    await browser.waitUntil(() =>
      text(shadow(studio, '.spoken')).startsWith('Step 1 of 5')
    )
  })

  it('goes through the run to its end while it plays', async () => {
    const studio = await mountStudio()
    await browser.waitUntil(() => current(studio).startsWith('click'))
    const shown = shownCommands()
    press('.')
    press('.')
    press(' ')
    await browser.waitUntil(() => shown.names.length === COMMANDS.length)
    shown.stop()
    expect(shown.names).toEqual(['url', 'getTitle', 'url', 'url', 'click'])
  })

  // Regression: playback went on, and took the picked action's place.
  it('stops playing when an action is picked in the list', async () => {
    const studio = await mountStudio()
    await browser.waitUntil(() => current(studio).startsWith('click'))
    press('ArrowLeft')
    await settle(studio)
    press(' ')
    await settle(studio)
    expect(playing(studio)).toBe(true)

    window.dispatchEvent(
      new CustomEvent('show-command', { detail: { command: COMMANDS[1] } })
    )
    await browser.waitUntil(() => current(studio) === 'getTitle')
    expect(playing(studio)).toBe(false)
  })

  it('leaves its keys to a field being typed in', async () => {
    const studio = await mountStudio()
    const field = document.createElement('input')
    studio.after(field)
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'p', bubbles: true, composed: true })
    )
    await settle(studio)
    expect(shadow<HTMLElement>(studio, '.inspector')!.hidden).toBe(false)
  })
})
