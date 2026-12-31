// The browsers of a parallel run, stacked: which is in front, and what a click brings along.
// When each comes and goes is `tests/browser-windows.test.ts`.

import { noteWorker, type CommandLog } from '@wdio/devtools-shared'
import type { BrowserStack } from '@components/studio/browser-stack.js'
import type { DevtoolsStudio } from '@components/studio/studio.js'

import { suiteRegistry } from '../shell/fixtures.js'
import { shadow, shadowAll, text } from '../support/queries.js'
import { current, mountStudio, named } from './fixtures.js'
import { frames, going, shownCommands, step, suite } from './run.js'

type State = 'running' | 'passed' | 'failed'

const suiteOf = (name: string, state: State) => ({
  ...suite,
  uid: name,
  title: name,
  state,
  end: undefined,
  tests: [{ ...going, uid: `${name}-test`, title: `${name} test`, state }]
})
const runOf = (states: Record<string, State>) =>
  suiteRegistry(
    ...Object.entries(states).map(([name, state]) => suiteOf(name, state))
  )
const did = (
  worker: number,
  id: number,
  name: string,
  more: Partial<CommandLog>
) => {
  const command = step(id, `${name}-test`, more)
  noteWorker([command], worker)
  return command
}
const COMMANDS = [
  did(1, 1, 'Cart', { command: 'url' }),
  did(2, 2, 'Menu', { command: 'click' }),
  did(3, 3, 'Login', { command: 'getText' })
]
const RUNNING = { Cart: 'running', Menu: 'running', Login: 'running' } as const

const bars = (studio: DevtoolsStudio) =>
  shadowAll<HTMLButtonElement>(
    shadow<BrowserStack>(studio, 'wdio-devtools-browser-stack')!,
    'button:not([inert])'
  )
const names = (studio: DevtoolsStudio) =>
  bars(studio).map((bar) => text(bar.querySelector('.test')))

describe('the browsers of a parallel run', () => {
  // A smaller page keeps its room, with fewer of them behind it.
  before(() => browser.setWindowSize(1400, 900))

  it('lie behind the one in front, each with its test', async () => {
    const studio = await mountStudio(COMMANDS, runOf(RUNNING))
    await browser.waitUntil(() => bars(studio).length === 2)
    expect(named(studio)).toBe('Cart test')
    expect(names(studio)).toEqual(['Menu test', 'Login test'])
    expect(bars(studio)[0].ariaLabel).toBe(
      'Bring to the front: Menu test, Menu, running'
    )

    const page = shadow(studio, 'wdio-devtools-browser')!
    const top = (element: Element) => element.getBoundingClientRect().top
    await browser.waitUntil(
      () => top(page) <= top(bars(studio)[1]) && top(bars(studio)[1]) > 0
    )
  })

  it('come to the front with a click, and are followed there', async () => {
    const studio = await mountStudio(COMMANDS, runOf(RUNNING))
    const selected: string[] = []
    const listener = (event: CustomEvent<string>) => {
      selected.push(event.detail)
    }
    window.addEventListener('app-test-select', listener)
    try {
      await browser.waitUntil(() => bars(studio).length === 2)
      bars(studio)[1].focus()
      bars(studio)[1].click()
      await browser.waitUntil(() => named(studio) === 'Login test')
      expect(names(studio)).toEqual(['Cart test', 'Menu test'])
      expect(selected[selected.length - 1]).toBe('Login-test')
      await frames(3)
      const stack = shadow(studio, 'wdio-devtools-browser-stack')!
      expect(stack.shadowRoot!.activeElement?.ariaLabel).toContain('Cart test')

      studio.commands = [
        ...COMMANDS,
        did(1, 4, 'Cart', { command: 'pause' }),
        did(3, 5, 'Login', { command: 'getTitle' })
      ]
      await browser.waitUntil(() => current(studio) === 'getTitle')
    } finally {
      window.removeEventListener('app-test-select', listener)
    }
  })

  // Regression: the bar was gone at once, and its page popped up in place of the other.
  it('go into the window in front, over the others', async () => {
    const studio = await mountStudio(COMMANDS, runOf(RUNNING))
    await browser.waitUntil(() => bars(studio).length === 2)
    const all = bars(studio)
    all[1].click()
    await browser.waitUntil(() => all[1].inert)
    expect(all[1].style.getPropertyValue('--at')).toBe('0')
    expect(all[1].style.getPropertyValue('--depth')).toBe('0')
    expect(names(studio)).toEqual(['Cart test', 'Menu test'])
    await browser.waitUntil(() => !all[1].isConnected)
    expect(all[0].isConnected).toBe(true)
  })

  it('come to the front with their test in the list', async () => {
    const studio = await mountStudio(COMMANDS, runOf(RUNNING))
    await browser.waitUntil(() => bars(studio).length === 2)
    window.dispatchEvent(
      new CustomEvent('app-test-select', { detail: 'Menu-test' })
    )
    await browser.waitUntil(() => named(studio) === 'Menu test')
    expect(shadowAll(studio, '[stacked]').length).toBe(1)
  })

  it('take the list and the source along', async () => {
    const callSource = '/repo/login.e2e.ts:7:5'
    const told: unknown[] = []
    const listener = (event: Event) => told.push((event as CustomEvent).detail)
    const names = ['app-test-reveal', 'app-source-track']
    names.forEach((name) => window.addEventListener(name, listener))
    try {
      const studio = await mountStudio(
        [...COMMANDS, did(3, 4, 'Login', { command: 'getText', callSource })],
        runOf(RUNNING)
      )
      await browser.waitUntil(() => bars(studio).length === 2)
      expect(told).toEqual([{ uid: 'Cart-test' }])
      bars(studio)[1].click()
      await browser.waitUntil(() => told.length === 4)
      expect(told.slice(1)).toEqual([
        { uid: 'Login-test', open: true },
        { callSource },
        { uid: 'Login-test' }
      ])
    } finally {
      names.forEach((name) => window.removeEventListener(name, listener))
    }
  })

  it('show their page while they are pointed at', async () => {
    const studio = await mountStudio(COMMANDS, runOf(RUNNING))
    await browser.waitUntil(() => bars(studio).length === 2)
    bars(studio)[0].dispatchEvent(new PointerEvent('pointermove'))
    await browser.waitUntil(() => bars(studio)[0].querySelector('img') !== null)
    expect(bars(studio)[1].className).toBe('up')
    bars(studio)[0].dispatchEvent(new PointerEvent('pointerleave'))
    await browser.waitUntil(() => bars(studio)[0].querySelector('img') === null)
  })

  it('fold into the one that failed when the run is over', async () => {
    const studio = await mountStudio(COMMANDS, runOf(RUNNING))
    await browser.waitUntil(() => bars(studio).length === 2)
    studio.commands = [
      ...COMMANDS,
      did(2, 4, 'Menu', {
        command: 'click',
        error: { name: 'Error', message: 'no element' }
      })
    ]
    studio.suites = runOf({ Cart: 'passed', Menu: 'failed', Login: 'passed' })
    await browser.waitUntil(() => named(studio) === 'Menu test')
    await browser.waitUntil(() => shadowAll(studio, '[stacked]').length === 0)
    expect(bars(studio).length).toBe(0)
    expect(named(studio)).toBe('Menu test')
  })

  // Regression: with no test running for a moment the run counted as over, and what had failed jumped to the front and back.
  it('stay as they are while the run has tests to come', async () => {
    const failed = did(2, 4, 'Menu', {
      command: 'click',
      error: { name: 'Error', message: 'no element' }
    })
    const studio = await mountStudio([...COMMANDS, failed], runOf(RUNNING), {
      plan: { files: { 'cart.js': 2 } }
    })
    await browser.waitUntil(() => bars(studio).length === 2)
    const shown = shownCommands()
    studio.suites = runOf({ Cart: 'passed', Menu: 'failed', Login: 'passed' })
    await new Promise((resolve) => setTimeout(resolve, 1700))
    shown.stop()
    expect(shown.names).toEqual([])
    expect(named(studio)).toBe('Cart test')
    expect(names(studio)).toEqual(['Menu test'])

    studio.plan = undefined
    await browser.waitUntil(() => named(studio) === 'Menu test')
  })

  it('stay on the picked one when the run is over', async () => {
    const studio = await mountStudio(COMMANDS, runOf(RUNNING))
    await browser.waitUntil(() => bars(studio).length === 2)
    bars(studio)[1].click()
    await browser.waitUntil(() => named(studio) === 'Login test')
    studio.suites = runOf({ Cart: 'failed', Menu: 'passed', Login: 'passed' })
    await browser.waitUntil(() => bars(studio).length === 0)
    expect(named(studio)).toBe('Login test')
  })

  it('are not there for one browser at a time', async () => {
    const studio = await mountStudio(
      COMMANDS.slice(0, 2),
      runOf({ Cart: 'passed', Menu: 'running' })
    )
    await browser.waitUntil(() => named(studio) === 'Menu test')
    expect(names(studio)).toEqual([])
  })
})
