import '@/app.js'
import type { WebdriverIODevtoolsApplication } from '@/app.js'
import { CACHE_ID, DARK_MODE_KEY } from '@/controller/constants.js'
import { POPOUT_QUERY } from '@components/workbench/compare/constants.js'
import type { DevtoolsHeader } from '@components/header.js'
import type { DevtoolsSidebar } from '@components/sidebar.js'
import type { DevtoolsSidebarExplorer } from '@components/sidebar/explorer.js'
import type { ExplorerTestEntry } from '@components/sidebar/test-suite.js'
import type { DevtoolsShortcuts } from '@components/shortcuts-overlay.js'
import type { DevtoolsStudio } from '@components/studio/studio.js'
import type { DevtoolsCompare } from '@components/workbench/compare.js'

import { mount, settle } from '../support/mount.js'
import { shadow, shadowAll, text, texts } from '../support/queries.js'
import {
  installFakeBackend,
  loginCommands,
  loginRun,
  openClientSocket,
  standaloneMetadata,
  testrunnerMetadata,
  traceZip,
  type ServedZips,
  waitFor
} from './fixtures.js'
import type { FakeBackend } from './fixtures.js'

const APP = 'wdio-devtools'
const HEADER = 'wdio-devtools-header'
const START = 'wdio-devtools-start'
const SIDEBAR = 'wdio-devtools-sidebar'
const EXPLORER = 'wdio-devtools-sidebar-explorer'
const STUDIO = 'wdio-devtools-studio'
const SHORTCUTS = 'wdio-devtools-shortcuts'
const COMPARE = 'wdio-devtools-compare'
const MAIN = 'section[role="main"]'
const TREE_GRIP = '.tree-grip'
const ROW = 'wdio-test-entry'
const ROW_LABEL = 'wdio-test-entry > label'
const BACKDROP = '.backdrop'
const PLAYER_CONTROLS = 'wdio-devtools-trace-player-controls'
const EMPTY_COMPARISON = '.empty-state'

/** A `[scope, data]` pair as it arrives on the dashboard's client socket. */
type Frame = [string, unknown]

const METADATA: Frame = ['metadata', testrunnerMetadata]
const STANDALONE: Frame = ['metadata', standaloneMetadata]
const SUITES: Frame = ['suites', loginRun.frame]
const COMMANDS: Frame = ['commands', loginCommands]

let backend: FakeBackend | undefined

afterEach(() => {
  backend?.restore()
  backend = undefined
  // A live socket caches the trace it delivered, and the sidebar remembers its
  // width — both would otherwise decide what the next mount renders.
  localStorage.removeItem(CACHE_ID)
  localStorage.removeItem('studioTree')
})

async function mountApp(options: { served?: ServedZips } = {}) {
  backend = installFakeBackend(options)
  return mount<WebdriverIODevtoolsApplication>(APP)
}

/** The live dashboard: the app boots, finds no trace to play, and subscribes.
 *  Frames are pushed after `open` because that is when the app starts reading
 *  the socket. */
async function liveApp(...frames: Frame[]) {
  const app = await mountApp()
  const socket = await openClientSocket(backend!)
  await settle(app)
  for (const [scope, data] of frames) {
    socket.send(scope, data)
  }
  await settle(app)
  await settleTree(app)
  return { app, socket }
}

async function playerApp(zip = traceZip()) {
  const app = await mountApp({ served: { zips: [zip] } })
  await waitFor(() => app.dataManager.hasConnection, 'the served trace to load')
  await settle(app)
  return app
}

function studio(app: Element): DevtoolsStudio {
  const el = shadow<DevtoolsStudio>(app, STUDIO)
  if (!el) {
    throw new Error('the app rendered no studio')
  }
  return el
}

const sidebarOf = (app: Element) =>
  shadow<DevtoolsSidebar>(studio(app), SIDEBAR)

function explorerOf(app: Element): DevtoolsSidebarExplorer {
  const sidebar = sidebarOf(app)
  if (!sidebar) {
    throw new Error('the app rendered no sidebar')
  }
  const explorer = shadow<DevtoolsSidebarExplorer>(sidebar, EXPLORER)
  if (!explorer) {
    throw new Error('the sidebar rendered no explorer')
  }
  return explorer
}

/** Each element down the tree renders in its own update cycle. */
async function settleTree(app: WebdriverIODevtoolsApplication): Promise<void> {
  const shown = shadow<DevtoolsStudio>(app, STUDIO)
  if (!shown) {
    return
  }
  await settle(shown)
  const sidebar = sidebarOf(app)
  if (!sidebar) {
    return
  }
  await settle(sidebar)
  const explorer = explorerOf(app)
  await settle(explorer)
  for (const row of shadowAll<ExplorerTestEntry>(explorer, ROW)) {
    await settle(row)
  }
}

const treeLabels = (app: Element) => texts(explorerOf(app), ROW_LABEL)

const rowState = (app: Element, uid: string) =>
  shadow(explorerOf(app), `${ROW}[uid="${uid}"]`)?.getAttribute('state')

function overlay(app: Element): DevtoolsShortcuts {
  const el = shadow<DevtoolsShortcuts>(app, SHORTCUTS)
  if (!el) {
    throw new Error('the app rendered no shortcuts overlay')
  }
  return el
}

const press = (key: string) =>
  window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }))

/** `show-command` is the app's own output for keyboard navigation. Typed with the
 *  event map's own `CommandEventProps`, so a detail missing a field the contract
 *  declares is a spec failure rather than a silently absent property. */
async function showCommand(
  app: WebdriverIODevtoolsApplication,
  act: () => void
): Promise<CommandEventProps[]> {
  const received: CommandEventProps[] = []
  const listener = (event: Event) =>
    received.push((event as CustomEvent<CommandEventProps>).detail)
  window.addEventListener('show-command', listener)
  try {
    act()
    await settle(app)
  } finally {
    window.removeEventListener('show-command', listener)
  }
  return received
}

describe('wdio-devtools', () => {
  it('holds the shape of the player while a served trace opens, then hands over to it', async () => {
    const app = await mountApp({ served: { zips: [traceZip()] } })
    await waitFor(
      () => Boolean(shadow(app, 'wdio-devtools-placeholder[layout="studio"]')),
      'the skeleton'
    )
    expect(shadowAll(app, 'wdio-devtools-start')).toHaveLength(0)

    await waitFor(
      () => Boolean(shadow(app, '[leaving]')),
      'the skeleton to fade over the player'
    )
    expect(shadowAll(app, STUDIO)).toHaveLength(1)

    await waitFor(() => !shadow(app, '[leaving]'), 'the skeleton to go')
  })

  describe('boot', () => {
    it('holds the shape of the run while it connects, then hands over to it', async () => {
      const app = await mountApp()
      const skeleton = () =>
        shadow(app, 'wdio-devtools-placeholder[layout="studio"][live]')
      await waitFor(
        () => backend!.sockets.length > 0,
        'the client subscription'
      )
      await settle(app)
      expect(skeleton()).toBeTruthy()
      expect(shadowAll(app, START)).toHaveLength(0)

      await openClientSocket(backend!)
      await settle(app)
      expect(shadowAll(app, STUDIO)).toHaveLength(1)
      await waitFor(() => !skeleton(), 'the skeleton to go')
    })

    it('renders the header and the onboarding screen when there is nothing to connect to', async () => {
      const app = await mountApp()
      await waitFor(
        () => backend!.sockets.length > 0,
        'the client subscription'
      )
      backend!.sockets[0].fail()
      await settle(app)

      expect(shadowAll(app, HEADER)).toHaveLength(1)
      expect(shadowAll(app, START)).toHaveLength(1)
      expect(shadowAll(app, MAIN)).toHaveLength(0)
      expect(shadowAll(app, STUDIO)).toHaveLength(0)
    })

    it('subscribes to the dashboard client socket', async () => {
      const app = await mountApp()
      await waitFor(
        () => backend!.sockets.length > 0,
        'the client subscription'
      )
      await settle(app)

      expect(backend!.sockets).toHaveLength(1)
      expect(backend!.sockets[0].url).toContain('/client')
    })

    it('closes its socket when it leaves the DOM', async () => {
      const app = await mountApp()
      const socket = await openClientSocket(backend!)
      await settle(app)

      app.remove()

      expect(socket.closed).toBe(true)
    })

    it('swaps the onboarding screen for the studio once connected', async () => {
      const { app } = await liveApp()

      expect(shadowAll(app, START)).toHaveLength(0)
      expect(shadowAll(app, MAIN)).toHaveLength(1)
      expect(shadowAll(app, STUDIO)).toHaveLength(1)
      expect(shadowAll(app, HEADER)).toHaveLength(1)
    })
  })

  describe('live testrunner session', () => {
    it('renders the test tree beside the page', async () => {
      const { app } = await liveApp(METADATA)

      expect(shadowAll(studio(app), SIDEBAR)).toHaveLength(1)
      expect(shadowAll(app, STUDIO)).toHaveLength(1)
    })

    it('keeps the tree its room before the session reports what captured it', async () => {
      const { app } = await liveApp()

      expect(
        shadowAll(explorerOf(app), 'wdio-devtools-placeholder')
      ).toHaveLength(1)
      expect(shadowAll(studio(app), TREE_GRIP)).toHaveLength(1)
    })

    it('renders no test tree for a standalone capture, which has no runner', async () => {
      const { app } = await liveApp(STANDALONE)

      expect(shadowAll(studio(app), SIDEBAR)).toHaveLength(0)
      expect(shadowAll(app, STUDIO)).toHaveLength(1)
    })

    it('shows no player controls in a live session', async () => {
      const { app } = await liveApp(METADATA)

      expect(studio(app).playerMode).toBe(false)
      expect(shadowAll(studio(app), PLAYER_CONTROLS)).toHaveLength(0)
    })

    it('hands the reported suites down to the test tree', async () => {
      const { app } = await liveApp(METADATA, SUITES)

      expect(treeLabels(app)).toEqual(loginRun.rowLabels)
    })

    // Every other spec sees each frame at once, as a hidden page does.
    it('shows a burst a visible page gathered as if each frame had come alone', async () => {
      const app = await mountApp()
      const socket = await openClientSocket(backend!)
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        value: false
      })
      const [url, click] = loginCommands
      const passed = { ...click, title: 'signs in' }
      const shown = () => app.dataManager.commandsContextProvider.value ?? []

      const burst: Frame[] = [
        METADATA,
        SUITES,
        ['commands', [{ ...url, args: ['about:blank'] }]],
        ['clearExecutionData', {}],
        SUITES,
        ['commands', [url]],
        ['commands', [click]],
        ['replaceCommand', { oldTimestamp: click.timestamp, command: passed }]
      ]
      burst.forEach(([scope, data]) => socket.send(scope, data))
      expect(shown()).toEqual([])

      await waitFor(() => shown().length === 2, 'the burst to be handed over')
      await settle(app)
      await settleTree(app)
      expect(shown()).toEqual([url, passed])
      expect(treeLabels(app)).toEqual(loginRun.rowLabels)
      expect(rowState(app, loginRun.failing.uid)).toBe('failed')
    })

    it('ignores a frame that carries no data', async () => {
      const { app, socket } = await liveApp(METADATA, SUITES)

      socket.send('suites', null)
      await settle(app)
      await settleTree(app)

      expect(treeLabels(app)).toEqual(loginRun.rowLabels)
    })
  })

  describe('the playback keys', () => {
    it('still play and jump while the timeline has the keyboard focus', async () => {
      const { app } = await liveApp(METADATA)
      const strip = document.createElement('div')
      strip.role = 'slider'
      strip.tabIndex = 0
      app.append(strip)
      const jumps: Event[] = []
      const onJump = (event: Event) => jumps.push(event)
      window.addEventListener('kbd:jump', onJump)

      for (const key of ['Tab', 'Home', 'End']) {
        strip.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, composed: true })
        )
      }

      window.removeEventListener('kbd:jump', onJump)
      expect(jumps).toHaveLength(2)
    })
  })

  describe('the pane divider', () => {
    before(() => browser.setWindowSize(1400, 900))

    it('moves with the arrow keys once reached with the keyboard', async () => {
      const { app } = await liveApp(METADATA)
      const divider = shadow<HTMLElement>(studio(app), TREE_GRIP)!
      const at = () => Number(divider.getAttribute('aria-valuenow'))
      const before = at()
      divider.focus()
      const press = (key: string) =>
        divider.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, composed: true })
        )

      press('Tab')
      press('ArrowRight')
      await settle(app)
      expect(at()).toBe(before + 24)

      press('ArrowLeft')
      await settle(app)
      expect(at()).toBe(before)
    })
  })

  describe('clearing execution data', () => {
    it('marks the whole tree running again when a rerun clears it', async () => {
      const { app } = await liveApp(METADATA, SUITES)

      app.dispatchEvent(
        new CustomEvent('clear-execution-data', {
          detail: { uid: '*', entryType: 'suite' }
        })
      )
      await settle(app)
      await settleTree(app)

      // A full rerun drops the previous run's leaf results, so the suite row,
      // under its spec file's, is all that is left, and it is running.
      expect(treeLabels(app)).toEqual([
        loginRun.rowLabels[0],
        loginRun.suite.title
      ])
      expect(rowState(app, loginRun.suite.uid)).toBe('running')
    })

    it('marks only the named test running when one test reruns', async () => {
      const { app } = await liveApp(METADATA, SUITES)

      app.dispatchEvent(
        new CustomEvent('clear-execution-data', {
          detail: { uid: loginRun.passing.uid, entryType: 'test' }
        })
      )
      await settle(app)
      await settleTree(app)

      expect(treeLabels(app)).toEqual(loginRun.rowLabels)
      expect(rowState(app, loginRun.passing.uid)).toBe('running')
      expect(rowState(app, loginRun.failing.uid)).toBe('failed')
    })
  })

  describe('trace player', () => {
    it('plays the trace the backend serves instead of subscribing', async () => {
      const app = await playerApp()

      expect(backend!.sockets).toHaveLength(0)
      expect(shadowAll(app, START)).toHaveLength(0)
      expect(shadowAll(app, STUDIO)).toHaveLength(1)
    })

    it('shows the player controls', async () => {
      const app = await playerApp()
      const panel = studio(app)
      await settle(panel)

      expect(panel.playerMode).toBe(true)
      expect(shadowAll(panel, PLAYER_CONTROLS)).toHaveLength(1)
    })

    it('renders no test tree, even for a testrunner-captured trace', async () => {
      const app = await playerApp()

      // The trace was recorded by a test runner; the player still drops the
      // tree because it has no run/rerun affordances.
      expect(app.dataManager.metadataContextProvider.value?.runner).toBe(
        'mocha'
      )
      expect(shadowAll(studio(app), SIDEBAR)).toHaveLength(0)
    })

    it('tells the shortcuts overlay the playback keys are live', async () => {
      const app = await playerApp()

      expect(overlay(app).playerMode).toBe(true)
    })
  })

  describe('a run of traces', () => {
    it('says so in the banner when a picked trace cannot be opened again, and keeps the row', async () => {
      const app = await mountApp({
        served: { zips: [traceZip(), traceZip()], fetchesBeforeFailing: 1 }
      })
      await waitFor(
        () => shadowAll(app, '[role="alert"]').length > 0,
        'the failed pick to be reported'
      )
      await settle(app)

      expect(text(shadow(app, '[role="alert"]'))).toContain(
        'Could not open run/t0/trace.zip'
      )
      expect(app.dataManager.hasConnection).toBe(false)
    })
  })

  describe('shortcuts overlay', () => {
    it('mounts the overlay closed', async () => {
      const { app } = await liveApp(METADATA)

      expect(overlay(app).open).toBe(false)
      expect(shadowAll(overlay(app), BACKDROP)).toHaveLength(0)
    })

    it('opens the overlay on ?', async () => {
      const { app } = await liveApp(METADATA)

      press('?')
      await settle(app)
      await settle(overlay(app))

      expect(overlay(app).open).toBe(true)
      expect(shadowAll(overlay(app), BACKDROP)).toHaveLength(1)
    })

    // Regression: with single-letter shortcuts off, ? is off too, and nothing led back to the switch.
    it('opens the overlay by the button in the header', async () => {
      const { app } = await liveApp(METADATA)

      const header = shadow(app, 'wdio-devtools-header')!
      shadow(header, '[aria-label="Keyboard shortcuts"]')!.click()
      await settle(app)

      expect(overlay(app).open).toBe(true)
    })

    it('closes it again on a second ?', async () => {
      const { app } = await liveApp(METADATA)

      press('?')
      await settle(app)
      press('?')
      await settle(app)
      await settle(overlay(app))

      expect(overlay(app).open).toBe(false)
      expect(shadowAll(overlay(app), BACKDROP)).toHaveLength(0)
    })

    it('gives the focus back to where it was, and keeps the keys to itself while open', async () => {
      const app = await playerApp()
      const opener = document.body.appendChild(document.createElement('button'))
      opener.focus()
      press('?')
      await settle(app)
      await settle(overlay(app))

      const played: Event[] = []
      const onPlay = (event: Event) => played.push(event)
      window.addEventListener('kbd:toggle-play', onPlay)
      shadow(overlay(app), 'header .x')!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: ' ',
          bubbles: true,
          composed: true,
          cancelable: true
        })
      )
      window.removeEventListener('kbd:toggle-play', onPlay)
      expect(played).toEqual([])

      press('?')
      await settle(app)
      await settle(overlay(app))
      expect(document.activeElement).toBe(opener)
      opener.remove()
    })

    it('closes it when the overlay asks to close', async () => {
      const { app } = await liveApp(METADATA)
      press('?')
      await settle(app)

      overlay(app).dispatchEvent(new CustomEvent('close'))
      await settle(app)
      await settle(overlay(app))

      expect(overlay(app).open).toBe(false)
    })

    it('tells the overlay the playback keys are dead in the live dashboard', async () => {
      const { app } = await liveApp(METADATA)

      expect(overlay(app).playerMode).toBe(false)
    })
  })

  describe('keyboard command navigation', () => {
    it('surfaces the first command on the first step forward', async () => {
      const { app } = await liveApp(METADATA, COMMANDS)

      const received = await showCommand(app, () => press('ArrowRight'))

      expect(received).toHaveLength(1)
      expect(received[0].command.command).toBe(loginCommands[0].command)
    })

    it('steps to the next command', async () => {
      const { app } = await liveApp(METADATA, COMMANDS)

      press('ArrowRight')
      await settle(app)
      const received = await showCommand(app, () => press('ArrowRight'))

      expect(received[0].command.command).toBe(loginCommands[1].command)
    })

    it('stops at the last command', async () => {
      const { app } = await liveApp(METADATA, COMMANDS)

      press('ArrowRight')
      press('ArrowRight')
      await settle(app)
      const received = await showCommand(app, () => press('ArrowRight'))

      expect(received).toEqual([])
    })

    it('jumps to the last command on End and back on Home', async () => {
      const { app } = await liveApp(METADATA, COMMANDS)

      const last = await showCommand(app, () => press('End'))
      const first = await showCommand(app, () => press('Home'))

      expect(last[0].command.command).toBe(loginCommands[1].command)
      expect(first[0].command.command).toBe(loginCommands[0].command)
    })

    it('walks the commands in captured order even when they arrive reversed', async () => {
      const { app } = await liveApp(METADATA, [
        'commands',
        [loginCommands[1], loginCommands[0]]
      ])

      const received = await showCommand(app, () => press('ArrowRight'))

      expect(received[0].command.command).toBe(loginCommands[0].command)
    })

    it('surfaces nothing while no command has been captured', async () => {
      const { app } = await liveApp(METADATA)

      const received = await showCommand(app, () => press('ArrowRight'))

      expect(received).toHaveLength(0)
    })

    it('leaves the keys to the timeline in the trace player', async () => {
      const app = await playerApp()

      const received = await showCommand(app, () => press('ArrowRight'))

      // The studio steps only in the live dashboard. In the player the timeline
      // answers the same key, stepping on from the action selected at mount, so
      // a second emitter would show up here.
      expect(received).toHaveLength(1)
      expect(received[0].command.command).toBe(loginCommands[1].command)
    })
  })

  // The sidebar row announces a selection as a bubbling, composed
  // `app-test-select`; only the shell can turn that into the selected-test
  // context the Compare tab and panel key on. Without this the selection moved
  // only on a preserve or a popout, so clicking a different test left Compare
  // showing the previous test's baseline.
  describe('test selection', () => {
    it('publishes a selected row as the selected test', async () => {
      const { app } = await liveApp(METADATA, SUITES)
      // The sidebar only appears once the metadata frame has been ingested,
      // which can land a tick after `liveApp` settles — without waiting on it
      // the row query races the mount and fails intermittently.
      await waitFor(() => Boolean(sidebarOf(app)), 'the sidebar to render')
      await settleTree(app)

      // The row sits three shadow roots down (app → studio → sidebar → explorer), so it
      // is reached through the explorer; the event's own `composed` flag is
      // what carries it back out to the shell.
      const row = shadow<HTMLElement>(
        explorerOf(app),
        `wdio-test-entry[uid="${loginRun.passing.uid}"]`
      )
      if (!row) {
        throw new Error('the explorer rendered no row for the passing test')
      }
      row.dispatchEvent(
        new CustomEvent('app-test-select', {
          detail: loginRun.passing.uid,
          bubbles: true,
          composed: true
        })
      )
      await settle(app)

      expect(app.dataManager.selectedTestUidContextProvider.value).toBe(
        loginRun.passing.uid
      )
    })

    it('marks the row of a test selected from outside the tree, as the search does', async () => {
      const { app } = await liveApp(METADATA, SUITES)
      await waitFor(() => Boolean(sidebarOf(app)), 'the sidebar to render')
      await settleTree(app)

      app.dispatchEvent(
        new CustomEvent('app-test-select', {
          detail: loginRun.passing.uid,
          bubbles: true,
          composed: true
        })
      )
      await settleTree(app)

      const row = shadow(
        explorerOf(app),
        `wdio-test-entry[uid="${loginRun.passing.uid}"]`
      )
      expect(row?.hasAttribute('selected')).toBe(true)
    })

    it('stops listening once it leaves the page', async () => {
      const { app } = await liveApp(METADATA, SUITES)
      app.remove()

      app.dispatchEvent(
        new CustomEvent('app-test-select', {
          detail: loginRun.passing.uid,
          bubbles: true,
          composed: true
        })
      )

      expect(
        app.dataManager.selectedTestUidContextProvider.value
      ).toBeUndefined()
    })
  })

  describe('theme', () => {
    const SUN = 'icon-mdi-white-balance-sunny'
    let osThemeEmulated = false

    /** Really flip the OS-level setting: `prefers-color-scheme` is overridden
     *  through CDP, so the page's live MediaQueryLists fire `change` the way they
     *  do when the user switches their system theme. */
    async function osThemeBecomes(theme: 'dark' | 'light'): Promise<void> {
      await browser.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: theme }]
      })
      osThemeEmulated = true
      expect(window.matchMedia('(prefers-color-scheme: dark)').matches).toBe(
        theme === 'dark'
      )
    }

    /** Flip it and wait for the page to hand the change to its listeners: the CDP
     *  command returns as soon as `matches` reports the new value, which is before
     *  the media query notifies anyone. Waiting on a listener of this spec's own is
     *  what keeps the assertions below from racing the shell and the header. */
    async function osThemeFlipsTo(theme: 'dark' | 'light'): Promise<void> {
      const delivered = new Promise<void>((resolve) => {
        window
          .matchMedia('(prefers-color-scheme: dark)')
          .addEventListener('change', () => resolve(), { once: true })
      })
      await osThemeBecomes(theme)
      await delivered
    }

    function header(app: Element): DevtoolsHeader {
      const el = shadow<DevtoolsHeader>(app, HEADER)
      if (!el) {
        throw new Error('the app rendered no header')
      }
      return el
    }

    /** The theme the header's control renders: the sun offers a way out of dark. */
    const headerTheme = (app: Element) =>
      shadow(header(app), SUN)?.className === 'show' ? 'dark' : 'light'

    const documentTheme = () =>
      document.body.classList.contains('dark') ? 'dark' : 'light'

    afterEach(async () => {
      localStorage.removeItem(DARK_MODE_KEY)
      document.body.classList.remove('dark')
      if (osThemeEmulated) {
        osThemeEmulated = false
        await browser.sendCommand('Emulation.setEmulatedMedia', {
          features: []
        })
      }
    })

    it('opens the dashboard in the stored dark theme', async () => {
      localStorage.setItem(DARK_MODE_KEY, 'true')

      const { app } = await liveApp(METADATA)

      // The stored theme is read when the shell renders, not when its module was
      // loaded — this value was written long after that.
      expect(shadowAll(app, HEADER)).toHaveLength(1)
      expect(document.body.classList.contains('dark')).toBe(true)
    })

    it('leaves the dashboard light when the stored theme says light', async () => {
      localStorage.setItem(DARK_MODE_KEY, 'false')
      document.body.classList.add('dark')

      await liveApp(METADATA)

      expect(document.body.classList.contains('dark')).toBe(false)
    })

    it('keeps the document and the header in step when the OS theme flips', async () => {
      localStorage.removeItem(DARK_MODE_KEY)
      await osThemeBecomes('light')
      const { app } = await liveApp(METADATA)
      expect([documentTheme(), headerTheme(app)]).toEqual(['light', 'light'])

      await osThemeFlipsTo('dark')
      await settle(header(app))

      // Regression: the shell followed the OS on its own, so the document went
      // dark while the header it renders kept showing the light-mode icon.
      expect([documentTheme(), headerTheme(app)]).toEqual(['dark', 'dark'])
    })
  })

  describe('compare popout', () => {
    const search = window.location.search

    afterEach(() => {
      history.replaceState(null, '', `${window.location.pathname}${search}`)
    })

    it('renders only the comparison when opened as a popout', async () => {
      const params = new URLSearchParams(search)
      params.set(POPOUT_QUERY.viewKey, POPOUT_QUERY.viewValue)
      params.set(POPOUT_QUERY.uidKey, loginRun.failing.uid)
      history.replaceState(null, '', `?${params.toString()}`)

      const { app } = await liveApp(METADATA, SUITES)

      expect(shadowAll(app, COMPARE)).toHaveLength(1)
      expect(shadowAll(app, HEADER)).toHaveLength(0)
      expect(shadowAll(app, SIDEBAR)).toHaveLength(0)
      expect(shadowAll(app, STUDIO)).toHaveLength(0)
    })

    it('selects the test the parent window was viewing', async () => {
      const params = new URLSearchParams(search)
      params.set(POPOUT_QUERY.viewKey, POPOUT_QUERY.viewValue)
      params.set(POPOUT_QUERY.uidKey, loginRun.failing.uid)
      history.replaceState(null, '', `?${params.toString()}`)

      const { app } = await liveApp(METADATA, SUITES)
      const compare = shadow<DevtoolsCompare>(app, COMPARE)
      await settle(compare!)

      expect(app.dataManager.selectedTestUidContextProvider.value).toBe(
        loginRun.failing.uid
      )
      // Nothing was preserved in this session, so the comparison says so.
      expect(text(shadow(compare!, EMPTY_COMPARISON))).toContain(
        'No baseline preserved.'
      )
    })
  })
})
