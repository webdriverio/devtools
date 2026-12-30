import { ContextProvider, type Context } from '@lit/context'
import type { CommandLog } from '@wdio/devtools-shared'

import { commandContext, sourceContext } from '@/controller/context.js'
import { commandCategory } from '@components/workbench/actionItems/category.js'
import '@components/workbench/source.js'
import type { DevtoolsSource } from '@components/workbench/source.js'
import type { DevtoolsFilePicker } from '@components/workbench/source/file-picker.js'

import { commandLog } from '../../support/builders.js'
import { mount, mountWithContext, settle } from '../../support/mount.js'
import { shadow, shadowAll, text, texts } from '../../support/queries.js'
import {
  HELPER_CALL_SOURCE,
  NAVIGATE_CALL_SOURCE,
  SET_VALUE_CALL_SOURCE,
  SPEC_FILE,
  SPEC_LINES,
  SET_VALUE_LINE,
  STEPS_CALL_SOURCE,
  STEPS_LINES,
  STEPS_SET_VALUE_LINE,
  loginSourceCommands,
  loginSources
} from './fixtures.js'

const PANEL = 'wdio-devtools-source'
const PICKER = 'wdio-devtools-file-picker'
const OPENER = '.opener'
const ONLY_NAME = '.only'
const LIST = '[role="listbox"]'
const ROW = '[role="option"]'
const SHOWN_ROW = '[role="option"][aria-selected="true"]'
const ROW_NAME = '.base'
const ROW_FOLDER = '.folder'
const ROW_COMMAND = '.command'
const AT = '.at .base'
const SEARCH = 'input'
const FOLDER = '.src-folder'
const COPY = 'wdio-devtools-copy-button'
const EDITOR_LINK = 'a.src-act'
const CHIP = '.cs-chip'
const NARROW_CHIP = '.cs-chip .narrow'
const CHIP_COMMAND = '.cs-chip .cmd'
const CHIP_LINE = '.cs-chip .ln'
const EDITOR = '.cm-editor'
const LINE = '.cm-line'
const CALL_SITE = '.cm-line.cm-callsite'
const NOT_CAPTURED = '.src-empty'
const PLACEHOLDER = 'wdio-devtools-placeholder'
const EMPTY_ICON = '.empty-state-icon'
const EMPTY_HEADING = '.empty-state-text'
const SKELETON = '.rows'

/** Copy the panel hands its placeholder — a terminal state whenever the run
 *  captured no source and no command reported a call site. */
const EMPTY_GLYPH = '📄'
const EMPTY_HEADING_TEXT = 'No source to show'

/** Theme token the panel exposes as `--cs`, per `ActionCategory`. Mirrors
 *  `source.ts`'s `CATEGORY_VAR`, which is module-private; `none` is the value
 *  the panel writes when there is no call site at all. */
const CATEGORY_COLOUR = {
  navigation: 'var(--vscode-charts-blue)',
  input: 'var(--vscode-charts-purple)',
  assertion: 'var(--vscode-charts-green)',
  query: 'var(--vscode-charts-yellow)',
  other: 'var(--vscode-descriptionForeground)',
  none: 'var(--vscode-descriptionForeground)'
}

/** The tint a command's call site should get — looked up by the classifier's
 *  verdict for that command, so a panel tinting by anything else fails. */
const tintFor = (command: string) => CATEGORY_COLOUR[commandCategory(command)]

/** `text()` collapses whitespace, so a rendered editor line is compared against
 *  its source line collapsed the same way. */
const collapsed = (line: string) => line.replace(/\s+/g, ' ').trim()

/** CodeMirror measures its viewport in a rAF — give it one before reading the
 *  lines it rendered. */
const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

async function mountSource(
  sources: Record<string, string>,
  commands: CommandLog[] = []
): Promise<DevtoolsSource> {
  const panel = await mountWithContext<DevtoolsSource>(PANEL, [
    { context: sourceContext, value: sources },
    { context: commandContext, value: commands }
  ])
  await settle(panel)
  await nextFrame()
  return panel
}

/** Ancestor the panel raises its own dock tab through (`source.ts:199-201`) —
 *  the only observable difference between the two call-source events, so it
 *  needs a host answering `closest('wdio-devtools-tabs')`. The real element is
 *  outside this spec's import graph, so the recorder is an unupgraded host
 *  carrying the one method the panel calls; `display: contents` keeps it out of
 *  the layout CodeMirror measures. */
interface TabsHost extends HTMLElement {
  activateTab: (label: string) => void
}

const tabsHosts: Element[] = []

afterEach(() => {
  for (const host of tabsHosts.splice(0)) {
    host.remove()
  }
})

async function mountSourceUnderTabs(
  sources: Record<string, string>,
  commands: CommandLog[] = []
): Promise<{ panel: DevtoolsSource; activated: string[] }> {
  const host = document.createElement('wdio-devtools-tabs') as TabsHost
  host.style.display = 'contents'
  const activated: string[] = []
  host.activateTab = (label) => activated.push(label)
  document.body.append(host)
  tabsHosts.push(host)

  for (const { context, value } of [
    { context: sourceContext, value: sources },
    { context: commandContext, value: commands }
  ]) {
    new ContextProvider(host, {
      context: context as Context<unknown, unknown>,
      initialValue: value
    }).hostConnected()
  }

  const panel = document.createElement(PANEL) as DevtoolsSource
  host.append(panel)
  await panel.updateComplete
  await nextFrame()
  return { panel, activated }
}

async function highlight(panel: DevtoolsSource, callSource: string) {
  window.dispatchEvent(
    new CustomEvent('app-source-highlight', { detail: callSource })
  )
  await settle(panel)
  await nextFrame()
}

async function track(
  panel: DevtoolsSource,
  callSource: string,
  command?: CommandLog
) {
  window.dispatchEvent(
    new CustomEvent('app-source-track', { detail: { callSource, command } })
  )
  await settle(panel)
  await nextFrame()
}

const picker = (panel: DevtoolsSource) =>
  shadow<DevtoolsFilePicker>(panel, PICKER)!

/** The file name the header shows, whichever way it is drawn. */
const shownFile = (panel: DevtoolsSource) =>
  text(shadow(picker(panel), OPENER) ?? shadow(picker(panel), ONLY_NAME))

async function openList(panel: DevtoolsSource): Promise<DevtoolsFilePicker> {
  shadow<HTMLElement>(picker(panel), OPENER)!.click()
  await settle(picker(panel))
  return picker(panel)
}

async function openFile(panel: DevtoolsSource, basename: string) {
  const list = await openList(panel)
  const row = shadowAll(list, ROW).find(
    (candidate) => text(candidate.querySelector(ROW_NAME)) === basename
  )
  if (!row) {
    throw new Error(`no file named "${basename}" in the list`)
  }
  row.click()
  await settle(panel)
  await nextFrame()
}

async function press(list: DevtoolsFilePicker, ...keys: string[]) {
  for (const key of keys) {
    await browser.keys([key])
    await settle(list)
  }
}

/** Nine files, one more than are listed without a search box. */
const manySources = Object.fromEntries(
  Array.from({ length: 9 }, (_, i) => [
    `/repo/test/pages/page${i}.ts`,
    `// ${i}`
  ])
)

const callSiteColour = (panel: DevtoolsSource) =>
  panel.style.getPropertyValue('--cs')

describe('wdio-devtools-source', () => {
  it('shows the recorded source without letting it be edited', async () => {
    const panel = await mountSource(loginSources)
    const content = shadow<HTMLElement>(panel, '.cm-content')!
    const before = content.textContent

    content.focus()
    await browser.keys(['x'])
    await nextFrame()

    expect(content.textContent).toBe(before)
    expect(content.getAttribute('aria-readonly')).toBe('true')
  })

  describe('file name', () => {
    it('shows the first captured file until another is picked', async () => {
      const panel = await mountSource(loginSources)

      expect(shownFile(panel)).toBe('login.e2e.ts')
      expect(shadow(picker(panel), OPENER)?.getAttribute('aria-label')).toBe(
        'login.e2e.ts, choose another of 2 files'
      )
    })

    it('is no button when there is no other file', async () => {
      const panel = await mountSource({ [SPEC_FILE]: SPEC_LINES.join('\n') })

      expect(shownFile(panel)).toBe('login.e2e.ts')
      expect(shadowAll(picker(panel), OPENER)).toHaveLength(0)
    })

    it('keeps the whole path in the hover title, beside its last folders', async () => {
      const panel = await mountSource(loginSources)

      expect(shadow(picker(panel), OPENER)?.getAttribute('title')).toBe(
        SPEC_FILE
      )
      expect(text(shadow(panel, FOLDER))).toBe('test / specs')
    })

    it('stays on one row at the narrow width, whatever its length', async () => {
      const long = `/repo/test/${'checkout-with-saved-address-'.repeat(4)}.steps.ts`
      const panel = await mountSource({ ...loginSources, [long]: '//' }, [
        commandLog({ command: 'click', callSource: `${long}:1:1` })
      ])
      panel.style.width = '330px'
      await highlight(panel, `${long}:1:1`)
      const bar = shadow(panel, '.src-toolbar')!

      expect(bar.scrollWidth).toBe(bar.clientWidth)
      expect(bar.clientHeight).toBeLessThan(45)
      expect(shownFile(panel).endsWith('.steps.ts')).toBe(true)
    })

    // Regression: the chip's long file name pushed the buttons out of the panel.
    it('keeps its buttons in a wide panel, back from a long name', async () => {
      const long = `/repo/test/${'checkout-with-saved-address-'.repeat(4)}.steps.ts`
      const panel = await mountSource({ ...loginSources, [long]: '//' }, [
        commandLog({ command: 'click', callSource: `${long}:1:1` })
      ])
      panel.style.width = '560px'
      await highlight(panel, `${long}:1:1`)
      await openFile(panel, 'login.e2e.ts')
      const bar = shadow(panel, '.src-toolbar')!

      expect(bar.scrollWidth).toBe(bar.clientWidth)
      expect(shadow(panel, CHIP)?.getAttribute('title')).toContain('.steps.ts')
    })

    it('offers copy-path and open-in-editor actions', async () => {
      const panel = await mountSource(loginSources)

      expect(shadow<HTMLElement & { text: string }>(panel, COPY)?.text).toBe(
        SPEC_FILE
      )
      expect(shadow(panel, EDITOR_LINK)?.getAttribute('aria-label')).toBe(
        'Open in editor'
      )
    })
  })

  describe('file list', () => {
    it('lists every file, one only a command names included, with its folder', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      const list = await openList(panel)

      expect(texts(list, ROW_NAME)).toEqual([
        'login.e2e.ts',
        'login.steps.ts',
        'helpers.ts'
      ])
      expect(texts(list, ROW_FOLDER)).toEqual([
        'specs',
        'step-definitions',
        'support'
      ])
    })

    it('tells files of the same name apart by more of their folders', async () => {
      const panel = await mountSource({
        '/repo/admin/steps/login.ts': '//',
        '/repo/shop/steps/login.ts': '//'
      })

      expect(texts(await openList(panel), ROW_FOLDER)).toEqual([
        'admin/steps',
        'shop/steps'
      ])
    })

    it("puts the step's file first, with its command and line", async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await highlight(panel, STEPS_CALL_SOURCE)
      const list = await openList(panel)

      expect(texts(list, ROW_NAME)[0]).toBe('login.steps.ts')
      expect(texts(list, ROW_COMMAND)).toEqual([
        `setValue L${STEPS_SET_VALUE_LINE}`
      ])
    })

    it('moves the mark to the file that was picked, and closes', async () => {
      const panel = await mountSource(loginSources)
      await openFile(panel, 'login.steps.ts')

      expect(shownFile(panel)).toBe('login.steps.ts')
      expect(shadowAll(picker(panel), LIST)).toHaveLength(0)
      const list = await openList(panel)
      expect(shadow(list, SHOWN_ROW)?.getAttribute('title')).toContain(
        'login.steps.ts'
      )
    })

    it('is driven by the keyboard, and gives the focus back', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      const list = await openList(panel)

      expect(texts(list, AT)).toEqual(['login.e2e.ts'])
      await press(list, 'End')
      expect(texts(list, AT)).toEqual(['helpers.ts'])
      await press(list, 'ArrowDown')
      expect(texts(list, AT)).toEqual(['login.e2e.ts'])
      await press(list, 'ArrowUp', 'Home', 'ArrowDown')
      expect(texts(list, AT)).toEqual(['login.steps.ts'])
      const id = shadow(list, LIST)?.getAttribute('aria-activedescendant')
      expect(text(shadow(list, `#${id} .base`))).toBe('login.steps.ts')
      await press(list, 'Enter')

      expect(shownFile(panel)).toBe('login.steps.ts')
      expect(list.shadowRoot?.activeElement).toBe(shadow(list, OPENER))
    })

    it('closes on Escape without picking, its keys kept from the page', async () => {
      const panel = await mountSource(loginSources)
      const list = await openList(panel)
      const heard: string[] = []
      const listen = (event: KeyboardEvent) => heard.push(event.key)
      window.addEventListener('keydown', listen)
      await press(list, 'ArrowDown', 'Escape')
      window.removeEventListener('keydown', listen)

      expect(heard).toEqual([])
      expect(shadowAll(list, LIST)).toHaveLength(0)
      expect(shownFile(panel)).toBe('login.e2e.ts')
      expect(list.shadowRoot?.activeElement).toBe(shadow(list, OPENER))
    })

    it('closes on a click outside it, and on its own button', async () => {
      const panel = await mountSource(loginSources)
      const list = await openList(panel)
      await $(shadow<HTMLElement>(panel, '.cm-content')!).click()
      await settle(list)
      expect(shadowAll(list, LIST)).toHaveLength(0)

      await openList(panel)
      await $(shadow<HTMLElement>(list, OPENER)!).click()
      await settle(list)
      expect(shadowAll(list, LIST)).toHaveLength(0)
    })

    it('finds a file by name once there are more than eight', async () => {
      const panel = await mountSource(manySources)
      const list = await openList(panel)
      await press(list, '7')

      expect(texts(list, ROW_NAME)).toEqual(['page7.ts'])
      await press(list, 'Enter')
      expect(shownFile(panel)).toBe('page7.ts')
      expect(shadowAll(await openList(panel), ROW)).toHaveLength(9)
    })

    it('says when no file has the name typed', async () => {
      const panel = await mountSource(manySources)
      const list = await openList(panel)
      await press(list, 'z')

      expect(shadowAll(list, ROW)).toHaveLength(0)
      expect(text(shadow(list, 'p'))).toBe('No file with that name')
    })

    it('has no search box for eight files or fewer', async () => {
      const panel = await mountSource(loginSources)

      expect(shadowAll(await openList(panel), SEARCH)).toHaveLength(0)
    })
  })

  describe('editor', () => {
    it('renders the captured source of the active file', async () => {
      const panel = await mountSource(loginSources)

      expect(texts(panel, LINE)).toEqual(SPEC_LINES.map(collapsed))
    })

    it('renders the source of the file that was picked', async () => {
      const panel = await mountSource(loginSources)
      await openFile(panel, 'login.steps.ts')

      expect(texts(panel, LINE)).toEqual(STEPS_LINES.map(collapsed))
      expect(shownFile(panel)).toBe('login.steps.ts')
    })

    it('reports a file the trace never captured instead of an editor', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await openFile(panel, 'helpers.ts')

      expect(text(shadow(panel, NOT_CAPTURED))).toBe(
        'Source for helpers.ts was not captured in this trace.'
      )
      expect(shadowAll(panel, EDITOR)).toHaveLength(0)
    })

    it('keeps the other files to pick from while reporting an uncaptured one', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await openFile(panel, 'helpers.ts')

      expect(shownFile(panel)).toBe('helpers.ts')
      expect(shadowAll(await openList(panel), ROW)).toHaveLength(3)
    })

    it('reports the uncaptured file a command named when nothing was captured', async () => {
      const panel = await mountSource({}, [
        commandLog({ command: 'getTitle', callSource: HELPER_CALL_SOURCE })
      ])

      expect(shadowAll(panel, PLACEHOLDER)).toHaveLength(0)
      expect(text(shadow(panel, NOT_CAPTURED))).toBe(
        'Source for helpers.ts was not captured in this trace.'
      )
    })
  })

  describe('call site', () => {
    it('highlights the line a source-highlight event names', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await highlight(panel, SET_VALUE_CALL_SOURCE)

      expect(texts(panel, CALL_SITE)).toEqual([
        collapsed(SPEC_LINES[SET_VALUE_LINE - 1])
      ])
    })

    it('raises its own dock tab for a source-highlight event', async () => {
      const { panel, activated } = await mountSourceUnderTabs(
        loginSources,
        loginSourceCommands
      )
      await highlight(panel, SET_VALUE_CALL_SOURCE)

      expect(activated).toEqual(['Source'])
      expect(texts(panel, CALL_SITE)).toEqual([
        collapsed(SPEC_LINES[SET_VALUE_LINE - 1])
      ])
    })

    // The one difference between the two events (`source.ts:199-201`): the
    // passive one moves the call site without pulling the dock to the Source
    // tab, so a reader who is on another tab is not yanked away from it.
    it('highlights the line a passive source-track event names without raising its tab', async () => {
      const { panel, activated } = await mountSourceUnderTabs(
        loginSources,
        loginSourceCommands
      )
      await track(panel, SET_VALUE_CALL_SOURCE)

      expect(activated).toEqual([])
      expect(texts(panel, CALL_SITE)).toEqual([
        collapsed(SPEC_LINES[SET_VALUE_LINE - 1])
      ])
    })

    it('opens the call source file before highlighting it', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await highlight(panel, STEPS_CALL_SOURCE)

      expect(shownFile(panel)).toBe('login.steps.ts')
      expect(texts(panel, CALL_SITE)).toEqual([
        collapsed(STEPS_LINES[STEPS_SET_VALUE_LINE - 1])
      ])
    })

    it('names the command and line of the call site in a chip', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await highlight(panel, SET_VALUE_CALL_SOURCE)

      expect(text(shadow(panel, CHIP_COMMAND))).toBe('setValue')
      expect(text(shadow(panel, CHIP_LINE))).toBe(`L${SET_VALUE_LINE}`)
      expect(text(shadow(panel, NARROW_CHIP))).toBe(`Line ${SET_VALUE_LINE}`)
      expect(shadow(panel, CHIP)?.classList.contains('failed')).toBe(false)
    })

    it('marks the chip and the list row of a step that failed', async () => {
      const panel = await mountSource(loginSources, [
        commandLog({
          command: 'click',
          callSource: SET_VALUE_CALL_SOURCE,
          error: { name: 'Error', message: 'not clickable' }
        })
      ])
      await highlight(panel, SET_VALUE_CALL_SOURCE)

      expect(shadow(panel, CHIP)?.classList.contains('failed')).toBe(true)
      expect(shadowAll(await openList(panel), '.dot.failed')).toHaveLength(1)
    })

    it('tints the call site with the category of the command that ran there', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await highlight(panel, SET_VALUE_CALL_SOURCE)

      expect(callSiteColour(panel)).toBe(tintFor('setValue'))
      expect(callSiteColour(panel)).toBe(CATEGORY_COLOUR.input)
    })

    it('tints a navigation call site with its own category colour', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await highlight(panel, NAVIGATE_CALL_SOURCE)

      expect(text(shadow(panel, CHIP_COMMAND))).toBe('url')
      expect(callSiteColour(panel)).toBe(tintFor('url'))
      expect(callSiteColour(panel)).toBe(CATEGORY_COLOUR.navigation)
      // The two categories really are distinct tints, so the assertion above
      // isn't satisfied by a panel that hard-codes one colour.
      expect(tintFor('url')).not.toBe(tintFor('setValue'))
    })

    it('highlights a line no command ran on without naming one', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await highlight(panel, `${SPEC_FILE}:4:1`)

      expect(texts(panel, CALL_SITE)).toEqual([collapsed(SPEC_LINES[3])])
      expect(shadowAll(panel, CHIP)).toHaveLength(0)
    })

    it('highlights nothing for a line past the end of the file', async () => {
      const panel = await mountSource(loginSources, [
        commandLog({ command: 'click', callSource: `${SPEC_FILE}:99:3` })
      ])
      await highlight(panel, `${SPEC_FILE}:99:3`)

      expect(shadowAll(panel, CALL_SITE)).toHaveLength(0)
      expect(text(shadow(panel, CHIP_LINE))).toBe('L99')
    })

    it('ignores a call source that carries no line number', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await highlight(panel, SPEC_FILE)

      expect(shadowAll(panel, CALL_SITE)).toHaveLength(0)
      expect(shadowAll(panel, CHIP)).toHaveLength(0)
      expect(shownFile(panel)).toBe('login.e2e.ts')
    })

    it('follows the step that was chosen when two tests ran the same line', async () => {
      const passed = commandLog({
        command: 'click',
        callSource: SET_VALUE_CALL_SOURCE
      })
      const failed = {
        ...passed,
        error: { name: 'Error', message: 'not clickable' }
      }
      const panel = await mountSource(loginSources, [passed, failed])
      const isRed = () => shadow(panel, CHIP)?.classList.contains('failed')

      await track(panel, SET_VALUE_CALL_SOURCE, failed)
      expect(isRed()).toBe(true)
      await track(panel, SET_VALUE_CALL_SOURCE, passed)
      expect(isRed()).toBe(false)
      // A failure's own link names only the line.
      await highlight(panel, SET_VALUE_CALL_SOURCE)
      expect(isRed()).toBe(true)
    })

    it('clears the highlight in another file, and leads back to the step', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await highlight(panel, SET_VALUE_CALL_SOURCE)
      await openFile(panel, 'login.steps.ts')

      expect(shadowAll(panel, CALL_SITE)).toHaveLength(0)
      expect(callSiteColour(panel)).toBe(CATEGORY_COLOUR.none)
      expect(text(shadow(panel, NARROW_CHIP))).toBe('Back to step')

      shadow<HTMLElement>(panel, CHIP)!.click()
      await settle(panel)
      await nextFrame()
      expect(shownFile(panel)).toBe('login.e2e.ts')
      expect(shadowAll(panel, CALL_SITE)).toHaveLength(1)
    })

    it('points the editor link at the call-site line', async () => {
      const panel = await mountSource(loginSources, loginSourceCommands)
      await highlight(panel, SET_VALUE_CALL_SOURCE)

      expect(shadow(panel, EDITOR_LINK)?.getAttribute('href')).toBe(
        `vscode://file/${SPEC_FILE}:${SET_VALUE_LINE}`
      )
    })

    it('points the editor link at the file itself before any call site', async () => {
      const panel = await mountSource(loginSources)

      expect(shadow(panel, EDITOR_LINK)?.getAttribute('href')).toBe(
        `vscode://file/${SPEC_FILE}`
      )
    })
  })

  describe('empty state', () => {
    it('renders the placeholder when no source and no call source was captured', async () => {
      const panel = await mountSource({}, [
        commandLog({ callSource: undefined })
      ])

      expect(shadowAll(panel, PLACEHOLDER)).toHaveLength(1)
      expect(shadowAll(panel, PICKER)).toHaveLength(0)
    })

    // Read inside the placeholder's own shadow root: the panel's `textContent`
    // stops at the placeholder's host, so it reads empty whether or not the
    // words render — which is how inert copy went unnoticed.
    it('says why there is no file to show', async () => {
      const panel = await mountSource({}, [
        commandLog({ callSource: undefined })
      ])
      const placeholder = shadow(panel, PLACEHOLDER)!

      expect(text(shadow(placeholder, EMPTY_HEADING))).toBe(EMPTY_HEADING_TEXT)
      expect(text(shadow(placeholder, EMPTY_ICON))).toBe(EMPTY_GLYPH)
    })

    // Distinct from the uncaptured-file notice above: that one names a file the
    // commands pointed at, this one is the no-file-at-all state.
    it('explains the empty panel instead of drawing a loading skeleton', async () => {
      const panel = await mountSource({}, [
        commandLog({ callSource: undefined })
      ])
      const placeholder = shadow(panel, PLACEHOLDER)!

      expect(shadowAll(placeholder, SKELETON)).toHaveLength(0)
      expect(shadowAll(panel, NOT_CAPTURED)).toHaveLength(0)
    })

    it('renders the placeholder before a provider supplies anything', async () => {
      const panel = await mount<DevtoolsSource>(PANEL)
      const placeholder = shadow(panel, PLACEHOLDER)!

      expect(shadowAll(panel, PLACEHOLDER)).toHaveLength(1)
      expect(text(shadow(placeholder, EMPTY_HEADING))).toBe(EMPTY_HEADING_TEXT)
    })
  })
})
