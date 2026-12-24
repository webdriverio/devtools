import type { CommandLog } from '@wdio/devtools-shared'

import { commandCategory } from '@components/workbench/actionItems/category.js'
import { rowLabel } from '@components/workbench/actionItems/target.js'
import { commandContext, framesContext } from '@/controller/context.js'
import '@components/workbench/logs.js'
import '@components/tabs.js'
import type { DevtoolsTabs } from '@components/tabs.js'
import type { DevtoolsCommandLogs } from '@components/workbench/logs.js'

import { commandLog } from '../../support/builders.js'
import { mount, mountWithContext, settle } from '../../support/mount.js'
import { shadow, shadowAll, text, texts } from '../../support/queries.js'

const PANEL = 'wdio-devtools-logs'
const EMPTY_STATE = '.cmd-empty'
const HEAD = '.cmd-head'
const CATEGORY_DOT = '.cat-dot'
const NAME = '.cmd-name'
const DURATION = '.cmd-dur'
const REFERENCE = '.cmd-ref'
const SECTION = '.dsec'
const DESCRIPTION = '.cmd-desc'
const ROW = '.kv'
const VALUE = '.kv .v'
const EMPTY_VALUE = '.kv .v.empty'

const LOGIN_URL = 'https://the-internet.herokuapp.com/login'

/** Reference target of `navigateTo` in the pinned `@wdio/protocols`. */
const NAVIGATE_REF = 'https://w3c.github.io/webdriver/#dfn-navigate-to'

/** Wider than the value column by two orders of magnitude, and whitespace-free
 *  so the collapsed assertion compares the whole string. The panel wraps it
 *  (CSS `word-break: break-all`) and never shortens the text. */
const LONG_ARG = `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUg'.repeat(40)}`

interface Section {
  title: string
  keys: string[]
  values: string[]
}

const sections = (panel: DevtoolsCommandLogs): Section[] =>
  shadowAll(panel, SECTION).map((section) => ({
    title: text(shadow(section, 'h4')),
    keys: texts(section, '.k'),
    values: texts(section, '.v')
  }))

const sectionTitles = (panel: DevtoolsCommandLogs) =>
  sections(panel).map((section) => section.title)

const sectionNamed = (panel: DevtoolsCommandLogs, title: string): Section => {
  const section = sections(panel).find((entry) => entry.title === title)
  if (!section) {
    throw new Error(`the panel rendered no "${title}" section`)
  }
  return section
}

const categoryOf = (panel: DevtoolsCommandLogs) =>
  [...(shadow(panel, CATEGORY_DOT)?.classList ?? [])].find(
    (name) => name !== 'cat-dot'
  )

const attrOf = (el: Element | null, name: string) =>
  el?.getAttribute(name) ?? null

/** A non-string value as the panel prints it, then whitespace-collapsed the way
 *  `text()` collapses the rendered cell. */
const prettyValue = (value: unknown) =>
  JSON.stringify(value, null, 2).replace(/\s+/g, ' ')

/** One macrotask, so a listener the panel failed to detach has had its turn —
 *  without it, "the removed panel did not react" would pass vacuously. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

async function mountLogs(): Promise<DevtoolsCommandLogs> {
  const panel = await mount<DevtoolsCommandLogs>(PANEL)
  await settle(panel)
  return panel
}

async function waitFor(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    if (cond()) {
      return
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

/** The panel's only input: the window event the Actions row, the player timeline
 *  and keyboard command navigation all dispatch. */
async function showCommand(
  panel: DevtoolsCommandLogs,
  command: CommandLog
): Promise<void> {
  window.dispatchEvent(new CustomEvent('show-command', { detail: { command } }))
  await waitFor(
    () => text(shadow(panel, NAME)) === rowLabel(command).name,
    `the panel to render ${command.command}`
  )
  await settle(panel)
}

/** A panel shown one command and then detached. `show-command` is a window-wide
 *  broadcast, so detaching is what keeps one panel per selection — it works only
 *  because the panel unlistens on disconnect. */
async function panelShowing(command: CommandLog): Promise<DevtoolsCommandLogs> {
  const panel = await mountLogs()
  await showCommand(panel, command)
  panel.remove()
  return panel
}

describe('wdio-devtools-logs', () => {
  // The protocol tables are imported on demand, so the suite's first resolution
  // lands an update after its command; every later one is synchronous.
  before(async () => {
    const panel = await mountLogs()
    await showCommand(panel, commandLog({ command: 'navigateTo' }))
    await waitFor(
      () => shadowAll(panel, REFERENCE).length === 1,
      'the protocol tables to load'
    )
    panel.remove()
  })

  describe('empty state', () => {
    it('asks for a selection while no command has been chosen', async () => {
      const panel = await mountLogs()

      expect(text(shadow(panel, EMPTY_STATE))).toBe(
        'Select a command to view its details'
      )
    })

    it('renders no header or detail sections without a command', async () => {
      const panel = await mountLogs()

      expect(shadowAll(panel, HEAD)).toHaveLength(0)
      expect(shadowAll(panel, SECTION)).toHaveLength(0)
    })

    it('replaces the empty state once a command is selected', async () => {
      const panel = await mountLogs()
      await showCommand(panel, commandLog({ command: 'getTitle', args: [] }))

      expect(shadowAll(panel, EMPTY_STATE)).toHaveLength(0)
      expect(text(shadow(panel, NAME))).toBe('getTitle')
    })
  })

  describe('header', () => {
    it('names the selected command', async () => {
      const panel = await panelShowing(commandLog({ command: 'elementClick' }))

      expect(text(shadow(panel, NAME))).toBe('elementClick')
    })

    it('marks the command with the dot of the category it belongs to', async () => {
      const commands = ['click', 'navigateTo', 'expect.toHaveText', 'getUrl']
      const panels = []
      for (const command of commands) {
        panels.push(await panelShowing(commandLog({ command })))
      }

      // Derived: the dot must follow the classifier's verdict for that command.
      expect(panels.map(categoryOf)).toEqual(
        commands.map((command) => `cat-${commandCategory(command)}`)
      )
      expect(panels.map(categoryOf)).toEqual([
        'cat-input',
        'cat-navigation',
        'cat-assertion',
        'cat-query'
      ])
    })

    it('falls back to the other category for a command it cannot classify', async () => {
      const panel = await panelShowing(
        commandLog({ command: 'takeScreenshot' })
      )

      expect(categoryOf(panel)).toBe('cat-other')
    })

    it('shows how long the command took', async () => {
      const milliseconds = await panelShowing(
        commandLog({ startTime: 1000, timestamp: 1320 })
      )
      const seconds = await panelShowing(
        commandLog({ startTime: 1000, timestamp: 2500 })
      )
      const instant = await panelShowing(
        commandLog({ startTime: 1000, timestamp: 1000 })
      )

      expect(text(shadow(milliseconds, DURATION))).toBe('320ms')
      expect(text(shadow(seconds, DURATION))).toBe('1.50s')
      expect(text(shadow(instant, DURATION))).toBe('0ms')
    })

    it('renders no duration for a command whose start was not recorded', async () => {
      const panel = await panelShowing(commandLog({ startTime: undefined }))

      expect(shadowAll(panel, DURATION)).toHaveLength(0)
    })

    it("says when it ran on the run's clock, which starts with the first picture", async () => {
      const click = commandLog({ startTime: 3000, timestamp: 3250 })
      const panel = await mountWithContext<DevtoolsCommandLogs>(PANEL, [
        { context: commandContext, value: [click] },
        { context: framesContext, value: [{ timestamp: 1000, entry: 'a.png' }] }
      ])
      await showCommand(panel, click)

      expect(text(shadow(panel, '.cmd-when'))).toBe(
        '250ms from 0:02.00 to 0:02.25'
      )
      panel.remove()
    })

    it('says why a failed command failed', async () => {
      const panel = await panelShowing(
        commandLog({ error: { name: 'Error', message: 'not clickable' } })
      )

      expect(text(shadow(panel, '.cmd-error'))).toBe('not clickable')
    })

    it('names the command as its row does, with what it acted on', async () => {
      const panel = await panelShowing(
        commandLog({
          command: 'fill',
          title: 'Element.fill("••••")',
          selector: '#password'
        })
      )

      expect(text(shadow(panel, NAME))).toBe('fill')
      expect(text(shadow(panel, '.cmd-target'))).toBe('#password')
    })

    it('links to the protocol reference of a command it can resolve', async () => {
      const panel = await panelShowing(commandLog({ command: 'navigateTo' }))

      const link = shadow(panel, REFERENCE)
      expect(text(link)).toBe('Reference ↗')
      expect(attrOf(link, 'href')).toBe(NAVIGATE_REF)
      expect(attrOf(link, 'target')).toBe('_blank')
    })

    it('renders no reference link for a command outside the protocols', async () => {
      const panel = await panelShowing(commandLog({ command: 'click' }))

      expect(shadowAll(panel, REFERENCE)).toHaveLength(0)
    })

    // Was pinned as a source bug: `command` was a public input
    // nothing bound, and the protocol lookup lived inside the event listener, so
    // the same command rendered its reference and description by event and
    // neither by property. The input is internal state now, the event is the
    // contract, and the definition is derived from the command the panel holds —
    // so each panel keeps the protocol of its own selection.
    it('resolves the protocol of each selection against the panel showing it', async () => {
      const first = await panelShowing(commandLog({ command: 'navigateTo' }))
      const second = await panelShowing(
        commandLog({ command: 'executeScript', args: ['return 1', []] })
      )

      expect(text(shadow(first, NAME))).toBe('navigateTo')
      expect(attrOf(shadow(first, REFERENCE), 'href')).toBe(NAVIGATE_REF)
      expect(sectionTitles(first)).toContain('Description')
      expect(text(shadow(second, NAME))).toBe('executeScript')
      expect(sectionTitles(second)).toContain('Description')
      expect(sectionNamed(second, 'Parameters').keys).toEqual([
        'script',
        'args'
      ])
    })
  })

  describe('description', () => {
    it("renders the protocol's description of the selected command", async () => {
      const panel = await panelShowing(commandLog({ command: 'navigateTo' }))

      expect(sectionTitles(panel)[0]).toBe('Description')
      expect(text(shadow(panel, DESCRIPTION))).toMatch(
        /^The navigateTo \(go\) command/
      )
    })

    it('renders no description section for a command outside the protocols', async () => {
      const panel = await panelShowing(commandLog({ command: 'click' }))

      expect(sectionTitles(panel)).not.toContain('Description')
      expect(shadowAll(panel, DESCRIPTION)).toHaveLength(0)
    })

    it('drops the resolved protocol when the next command has none', async () => {
      const panel = await mountLogs()
      await showCommand(panel, commandLog({ command: 'navigateTo' }))
      await showCommand(panel, commandLog({ command: 'click' }))

      expect(sectionTitles(panel)).not.toContain('Description')
      expect(shadowAll(panel, REFERENCE)).toHaveLength(0)
    })
  })

  describe('parameters', () => {
    it("names each argument after the protocol's parameter", async () => {
      const panel = await panelShowing(
        commandLog({ command: 'navigateTo', args: [LOGIN_URL] })
      )

      expect(sectionNamed(panel, 'Parameters')).toEqual({
        title: 'Parameters',
        keys: ['url'],
        values: [LOGIN_URL]
      })
    })

    it('names every argument of a multi-parameter command', async () => {
      const panel = await panelShowing(
        commandLog({
          command: 'executeScript',
          args: ['return document.title', []]
        })
      )

      const parameters = sectionNamed(panel, 'Parameters')
      expect(parameters.keys).toEqual(['script', 'args'])
      expect(parameters.values).toEqual(['return document.title', '[]'])
    })

    it('falls back to the argument position when no parameter name is known', async () => {
      const panel = await panelShowing(
        commandLog({ command: 'setValue', args: ['#username', 'tomsmith'] })
      )

      expect(sectionNamed(panel, 'Parameters').keys).toEqual([
        'argument 1',
        'argument 2'
      ])
    })

    it('pretty-prints an object argument', async () => {
      const size = { width: 1600, height: 900 }
      const panel = await panelShowing(
        commandLog({ command: 'setWindowSize', args: [size] })
      )

      expect(sectionNamed(panel, 'Parameters').values).toEqual([
        prettyValue(size)
      ])
      expect(sectionNamed(panel, 'Parameters').values).toEqual([
        '{ "width": 1600, "height": 900 }'
      ])
    })

    it('renders a null argument as null and flags the value as empty', async () => {
      const panel = await panelShowing(
        commandLog({ command: 'deleteCookies', args: [null] })
      )

      expect(sectionNamed(panel, 'Parameters').values).toEqual(['null'])
      expect(shadowAll(panel, EMPTY_VALUE)).toHaveLength(1)
    })

    it('renders an oversized argument in full rather than truncating it', async () => {
      const panel = await panelShowing(
        commandLog({ command: 'execute', args: [LONG_ARG] })
      )

      expect(text(shadow(panel, VALUE))).toBe(LONG_ARG)
    })

    it('renders no parameters section for a command called without arguments', async () => {
      const panel = await panelShowing(
        commandLog({ command: 'getTitle', args: [] })
      )

      expect(sectionTitles(panel)).not.toContain('Parameters')
      expect(shadowAll(panel, ROW)).toHaveLength(0)
    })
  })

  describe('result', () => {
    it('renders one row per entry of an object result', async () => {
      const rect = { x: 8, y: 240, width: 176, height: 32 }
      const panel = await panelShowing(
        commandLog({ command: 'getElementRect', args: [], result: rect })
      )

      // One row per own entry of the result, keyed and valued by it.
      expect(sectionNamed(panel, 'Result')).toEqual({
        title: 'Result',
        keys: Object.keys(rect),
        values: Object.values(rect).map(prettyValue)
      })
      expect(sectionNamed(panel, 'Result')).toEqual({
        title: 'Result',
        keys: ['x', 'y', 'width', 'height'],
        values: ['8', '240', '176', '32']
      })
    })

    it('renders a string result as a single value row', async () => {
      const panel = await panelShowing(
        commandLog({ command: 'getTitle', args: [], result: 'The Internet' })
      )

      expect(sectionNamed(panel, 'Result')).toEqual({
        title: 'Result',
        keys: ['value'],
        values: ['The Internet']
      })
    })

    it("leaves out a navigation's requests, which the Network tab lists", async () => {
      const result = { url: LOGIN_URL, resources: [{}, {}], resourceCount: 2 }
      const panel = await panelShowing(
        commandLog({ command: 'url', args: [], result })
      )
      const own = await panelShowing(
        commandLog({ command: 'execute', args: [], result: { resources: 3 } })
      )

      expect(sectionNamed(panel, 'Result').keys).toEqual([
        'url',
        'resourceCount'
      ])
      expect(sectionNamed(own, 'Result').keys).toEqual(['resources'])
    })

    it('keys an array result by position', async () => {
      const panel = await panelShowing(
        commandLog({
          command: 'findElements',
          args: ['css selector', 'a'],
          result: ['element-1', 'element-2']
        })
      )

      expect(sectionNamed(panel, 'Result').keys).toEqual(['0', '1'])
    })

    it('renders a false result rather than treating it as absent', async () => {
      const panel = await panelShowing(
        commandLog({ command: 'isElementSelected', args: [], result: false })
      )

      expect(sectionNamed(panel, 'Result').values).toEqual(['false'])
    })

    it('renders an empty-string result as a row rather than dropping it', async () => {
      const panel = await panelShowing(
        commandLog({ command: 'getText', args: [], result: '' })
      )

      expect(sectionNamed(panel, 'Result').keys).toEqual(['value'])
      expect(shadowAll(panel, EMPTY_VALUE)).toHaveLength(0)
    })

    it('renders no result section for a command that returned nothing', async () => {
      const panel = await panelShowing(
        commandLog({ command: 'elementClick', args: [], result: null })
      )

      expect(sectionTitles(panel)).not.toContain('Result')
    })
  })

  describe('section order', () => {
    it('renders the description, then the parameters, then the result', async () => {
      const panel = await panelShowing(
        commandLog({
          command: 'navigateTo',
          args: [LOGIN_URL],
          result: 'ok'
        })
      )

      expect(sectionTitles(panel)).toEqual([
        'Description',
        'Parameters',
        'Result'
      ])
    })

    it('replaces the rendered detail when another command is selected', async () => {
      const panel = await mountLogs()
      await showCommand(
        panel,
        commandLog({ command: 'navigateTo', args: [LOGIN_URL] })
      )
      await showCommand(
        panel,
        commandLog({ command: 'getTitle', args: [], result: 'The Internet' })
      )

      expect(text(shadow(panel, NAME))).toBe('getTitle')
      expect(sectionTitles(panel)).toEqual(['Description', 'Result'])
    })
  })

  describe('teardown', () => {
    it('stops reacting to selections once it leaves the document', async () => {
      const panel = await mountLogs()
      await showCommand(panel, commandLog({ command: 'navigateTo' }))
      panel.remove()

      window.dispatchEvent(
        new CustomEvent('show-command', {
          detail: { command: commandLog({ command: 'getTitle' }) }
        })
      )
      await flush()
      await settle(panel)

      expect(text(shadow(panel, NAME))).toBe('navigateTo')
      expect(attrOf(shadow(panel, REFERENCE), 'href')).toBe(NAVIGATE_REF)
    })

    it('hands the selection to the live panel without waking the replaced one', async () => {
      const replaced = await mountLogs()
      await showCommand(replaced, commandLog({ command: 'navigateTo' }))
      replaced.remove()
      const live = await mountLogs()

      await showCommand(live, commandLog({ command: 'getTitle' }))
      await flush()

      expect(text(shadow(live, NAME))).toBe('getTitle')
      expect(text(shadow(replaced, NAME))).toBe('navigateTo')
    })

    // The dispatchers sit outside the dock tab the panel renders in, so the
    // event is a window-wide broadcast by contract: every connected panel
    // follows the same selection, and detaching is what separates them.
    it('follows one selection in every panel that is still connected', async () => {
      const first = await mountLogs()
      const second = await mountLogs()

      await showCommand(first, commandLog({ command: 'getTitle' }))
      await settle(second)

      expect(text(shadow(first, NAME))).toBe('getTitle')
      expect(text(shadow(second, NAME))).toBe('getTitle')
    })

    it('reacts again once it is re-connected', async () => {
      const panel = await mountLogs()
      panel.remove()
      document.body.append(panel)

      await showCommand(panel, commandLog({ command: 'navigateTo' }))

      expect(text(shadow(panel, NAME))).toBe('navigateTo')
      expect(shadowAll(panel, HEAD)).toHaveLength(1)
    })
  })

  describe('the dock tab it opens', () => {
    /** The panel in the dock's Log tab, with the Network tab open. */
    async function docked(): Promise<{
      dock: DevtoolsTabs
      panel: DevtoolsCommandLogs
    }> {
      const dock = await mount<DevtoolsTabs>('wdio-devtools-tabs', {
        innerHTML:
          '<wdio-devtools-tab label="Network" active></wdio-devtools-tab>' +
          `<wdio-devtools-tab label="Log"><${PANEL}></${PANEL}></wdio-devtools-tab>`
      })
      await flush()
      await settle(dock)
      const panel = dock.querySelector<DevtoolsCommandLogs>(PANEL)!
      await settle(panel)
      return { dock, panel }
    }
    const openTab = (dock: DevtoolsTabs) =>
      dock.querySelector('wdio-devtools-tab[active]')?.getAttribute('label')

    it('leaves the dock on its tab when an action is shown', async () => {
      const { dock, panel } = await docked()

      await showCommand(panel, commandLog({ command: 'getTitle' }))

      expect(openTab(dock)).toBe('Network')
    })
  })
})
