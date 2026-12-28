import { browser } from '@wdio/globals'

import '@components/tabs.js'
import type { DevtoolsTab, DevtoolsTabs } from '@components/tabs.js'

import {
  DOCK_TAB_CHANGE_EVENT,
  DOCK_TABS_READY_EVENT,
  OPEN_DOCK_TAB_EVENT
} from '@/controller/constants.js'

import { mount, settle } from '../../support/mount.js'
import { shadow, shadowAll, text, texts } from '../../support/queries.js'

const TAG = 'wdio-devtools-tabs'
const NAV = 'nav'
const TAB_BUTTON = 'nav button'
const TAB_LABEL = 'nav button > span:first-child'
const BADGE = '.tab-badge'
const ACTIVE_BUTTON = 'nav button.tab-btn--active'

const CACHE_ID = 'test-active-dock-tab'

interface TabSpec {
  label: string
  badge?: number
  badgeTone?: string
  active?: boolean
}

/**
 * One tabs child as the workbench declares it: `label`, `badgeTone` and `active`
 * are ATTRIBUTES, and the count is left out of the markup — the workbench binds
 * it as a property (`.badge="${…}"` in workbench.ts), so `mountTabs` assigns it
 * that way instead of routing it through Lit's attribute converter.
 */
function markupFor(tabs: TabSpec[]): string {
  return tabs
    .map(
      ({ label, badgeTone, active }) =>
        `<wdio-devtools-tab label="${label}"` +
        (badgeTone === undefined ? '' : ` badgeTone="${badgeTone}"`) +
        (active ? ' active' : '') +
        `><p>${label} panel</p></wdio-devtools-tab>`
    )
    .join('')
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

interface MountOptions {
  cacheId?: string
  /** The player's dock: opens on the address's linked tab and writes picks back. */
  linked?: boolean
  /** Markup appended after the tabs, for the bar's named `actions` slot. */
  extraMarkup?: string
}

/** The bar builds its tab list in a `setTimeout` from `connectedCallback` — it
 *  waits for its light DOM to be parsed — so the nav only exists a macrotask
 *  after the mount resolves. */
async function mountTabs(
  tabs: TabSpec[],
  options: MountOptions = {}
): Promise<DevtoolsTabs> {
  const el = await mount<DevtoolsTabs>(TAG, {
    innerHTML: markupFor(tabs) + (options.extraMarkup ?? ''),
    ...(options.cacheId === undefined ? {} : { cacheId: options.cacheId }),
    ...(options.linked ? { linked: true } : {})
  })
  panels(el).forEach((panel, index) => {
    const badge = tabs[index]?.badge
    if (badge !== undefined) {
      panel.badge = badge
    }
  })
  await nextTask()
  await settle(el)
  return el
}

/** A tab tells the bar that its count changed, so the bar shows it within the same turn. */
async function badgesShown(el: DevtoolsTabs): Promise<void> {
  await nextTask()
  await settle(el)
}

/** A tab the workbench renders for one test, as it renders Compare. */
function keyedTab(label: string, key: string): HTMLElement {
  const tab = document.createElement('wdio-devtools-tab')
  tab.setAttribute('label', label)
  tab.setAttribute('data-key', key)
  return tab
}

const panels = (el: DevtoolsTabs) =>
  Array.from(el.querySelectorAll<DevtoolsTab>('wdio-devtools-tab'))

const activePanels = (el: DevtoolsTabs) =>
  panels(el)
    .filter((panel) => panel.hasAttribute('active'))
    .map((panel) => panel.getAttribute('label'))

const openTab = (label?: string) =>
  window.dispatchEvent(new CustomEvent('open-dock-tab', { detail: { label } }))

function tabButton(el: DevtoolsTabs, label: string): HTMLButtonElement {
  const found = shadowAll<HTMLButtonElement>(el, TAB_BUTTON).find((button) =>
    text(button).startsWith(label)
  )
  if (!found) {
    throw new Error(`no tab button rendered for "${label}"`)
  }
  return found
}

/** The workbench's own dock: an unbadged tab, a counted one, and the Errors tab
 *  which is the only one that asks for the danger tint. */
const DOCK: TabSpec[] = [
  { label: 'Source' },
  { label: 'Console', badge: 4 },
  { label: 'Errors', badge: 2, badgeTone: 'danger' }
]

describe('wdio-devtools-tabs', () => {
  afterEach(() => localStorage.removeItem(CACHE_ID))

  describe('the keyboard', () => {
    const openLabel = (el: DevtoolsTabs) =>
      text(shadow(el, '[role="tab"][aria-selected="true"]'))

    it('keeps one tab in the tab order and moves between tabs with the arrows', async () => {
      const el = await mountTabs(DOCK)
      await browser.keys('Tab')

      expect(shadowAll(el, '[role="tab"][tabindex="0"]')).toHaveLength(1)
      expect(openLabel(el)).toBe('Source')

      await browser.keys('ArrowRight')
      await settle(el)
      expect(openLabel(el)).toContain('Console')

      await browser.keys('End')
      await settle(el)
      expect(openLabel(el)).toContain('Errors')

      await browser.keys('ArrowRight')
      await settle(el)
      expect(openLabel(el)).toBe('Source')
      expect(text(el.shadowRoot?.activeElement as Element)).toBe('Source')
    })

    it('leaves the arrows to playback after a tab is clicked', async () => {
      const el = await mountTabs(DOCK)
      await browser.$(tabButton(el, 'Console') as never).click()
      let reached = 0
      const onKey = () => reached++
      window.addEventListener('keydown', onKey)
      await browser.keys('ArrowRight')
      window.removeEventListener('keydown', onKey)

      expect(openLabel(el)).toContain('Console')
      expect(reached).toBe(1)
    })
  })

  describe('the tab strip', () => {
    it('renders one button per labelled child, in child order', async () => {
      const el = await mountTabs(DOCK)

      expect(texts(el, TAB_LABEL)).toEqual(['Source', 'Console', 'Errors'])
    })

    it('opens the first tab when no child claims to be active', async () => {
      const el = await mountTabs(DOCK)

      expect(text(shadow(el, ACTIVE_BUTTON))).toBe('Source')
      expect(activePanels(el)).toEqual(['Source'])
    })

    it('opens the child that claims to be active instead of the first', async () => {
      const el = await mountTabs([
        { label: 'Source' },
        { label: 'Console', active: true }
      ])

      expect(text(shadow(el, ACTIVE_BUTTON))).toContain('Console')
      expect(activePanels(el)).toEqual(['Console'])
    })

    it('renders a single tab as the active one', async () => {
      const el = await mountTabs([{ label: 'Source' }])

      expect(shadowAll(el, TAB_BUTTON)).toHaveLength(1)
      expect(activePanels(el)).toEqual(['Source'])
    })

    it('renders no strip at all without any tabs', async () => {
      const el = await mountTabs([])

      expect(shadowAll(el, NAV)).toHaveLength(0)
      expect(shadowAll(el, TAB_BUTTON)).toHaveLength(0)
    })

    it('keeps a slotted action out of the tab list', async () => {
      const el = await mountTabs([{ label: 'Source' }], {
        extraMarkup: '<nav slot="actions"><button>collapse</button></nav>'
      })

      expect(texts(el, TAB_LABEL)).toEqual(['Source'])
    })

    it('adds a button for a tab that mounts after the strip', async () => {
      const el = await mountTabs([{ label: 'Source' }])

      const compare = document.createElement('wdio-devtools-tab')
      compare.setAttribute('label', 'Compare')
      el.append(compare)
      await nextTask()
      await settle(el)

      expect(texts(el, TAB_LABEL)).toEqual(['Source', 'Compare'])
      expect(activePanels(el)).toEqual(['Source'])
    })

    it('opens a tab asked for before it mounted, once it mounts', async () => {
      // Preserve & Rerun asks for Compare before its baseline has arrived to mount it.
      const el = await mountTabs([{ label: 'Source' }])
      window.dispatchEvent(
        new CustomEvent(OPEN_DOCK_TAB_EVENT, {
          detail: { label: 'Compare', whenMounted: true }
        })
      )
      await settle(el)
      expect(activePanels(el)).toEqual(['Source'])

      const compare = document.createElement('wdio-devtools-tab')
      compare.setAttribute('label', 'Compare')
      el.append(compare)
      await nextTask()
      await settle(el)

      expect(activePanels(el)).toEqual(['Compare'])
    })

    it("waits for the keyed tab asked for while another key's tab is shown", async () => {
      // Preserve & Rerun on one test while another test's Compare is still mounted.
      const el = await mountTabs([{ label: 'Source' }])
      el.append(keyedTab('Compare', 'test-a'))
      await nextTask()
      await settle(el)

      window.dispatchEvent(
        new CustomEvent(OPEN_DOCK_TAB_EVENT, {
          detail: { label: 'Compare', whenMounted: true, key: 'test-b' }
        })
      )
      await settle(el)
      expect(activePanels(el)).toEqual(['Source'])

      el.querySelector('[data-key="test-a"]')?.remove()
      el.append(keyedTab('Compare', 'test-b'))
      await nextTask()
      await settle(el)

      expect(activePanels(el)).toEqual(['Compare'])
      expect(el.querySelector('[active]')?.getAttribute('data-key')).toBe(
        'test-b'
      )
    })

    it('keeps the open tab open when it is rendered again as a new element', async () => {
      // Compare follows the selection: another test's comparison replaces the element.
      const el = await mountTabs([{ label: 'Source' }])
      el.append(keyedTab('Compare', 'test-a'))
      await nextTask()
      tabButton(el, 'Compare').click()
      await settle(el)

      el.querySelector('[data-key="test-a"]')?.remove()
      el.append(keyedTab('Compare', 'test-b'))
      await nextTask()
      await settle(el)

      expect(activePanels(el)).toEqual(['Compare'])
    })

    it('drops a tab asked for once mounted when the user opens another first', async () => {
      const el = await mountTabs(DOCK)
      window.dispatchEvent(
        new CustomEvent(OPEN_DOCK_TAB_EVENT, {
          detail: { label: 'Compare', whenMounted: true }
        })
      )
      tabButton(el, 'Console').click()
      await settle(el)

      const compare = document.createElement('wdio-devtools-tab')
      compare.setAttribute('label', 'Compare')
      el.append(compare)
      await nextTask()
      await settle(el)

      expect(activePanels(el)).toEqual(['Console'])
    })

    it('shows a tab the run asked for, without remembering it, but not over Compare', async () => {
      const el = await mountTabs([...DOCK, { label: 'Compare' }], {
        cacheId: 'dock'
      })
      const failed = async () => {
        window.dispatchEvent(
          new CustomEvent(OPEN_DOCK_TAB_EVENT, {
            detail: { label: 'Console', unasked: true }
          })
        )
        await settle(el)
      }
      tabButton(el, 'Source').click()
      await failed()
      expect(activePanels(el)).toEqual(['Console'])
      expect(localStorage.getItem('dock')).toBe('Source')

      tabButton(el, 'Compare').click()
      await failed()
      expect(activePanels(el)).toEqual(['Compare'])
    })

    it('gives the place of errors that opened by themselves to the source of a clicked action', async () => {
      const el = await mountTabs(DOCK)
      const send = async (detail: object) => {
        window.dispatchEvent(new CustomEvent(OPEN_DOCK_TAB_EVENT, { detail }))
        await settle(el)
      }
      const clicked = {
        label: 'Source',
        insteadOf: 'Errors',
        unasked: true
      }
      await send({ label: 'Errors', unasked: true })
      expect(activePanels(el)).toEqual(['Errors'])
      await send(clicked)
      expect(activePanels(el)).toEqual(['Source'])

      for (const chosen of ['Errors', 'Console']) {
        tabButton(el, chosen).click()
        await send({ label: chosen, unasked: true })
        await send(clicked)
        expect(activePanels(el)).toEqual([chosen])
      }
    })

    it('waits for no tab it was asked to open without whenMounted', async () => {
      const el = await mountTabs([{ label: 'Source' }])
      openTab('Compare')
      await settle(el)

      const compare = document.createElement('wdio-devtools-tab')
      compare.setAttribute('label', 'Compare')
      el.append(compare)
      await nextTask()
      await settle(el)

      expect(activePanels(el)).toEqual(['Source'])
    })

    it('opens the first tab when the open one unmounts', async () => {
      // The workbench drops the Compare tab as soon as its baseline goes; the
      // strip would otherwise keep pointing at a tab that no longer exists.
      const el = await mountTabs(DOCK)
      tabButton(el, 'Errors').click()
      await settle(el)

      panels(el)[2].remove()
      await nextTask()
      await settle(el)

      expect(texts(el, TAB_LABEL)).toEqual(['Source', 'Console'])
      expect(activePanels(el)).toEqual(['Source'])
      expect(text(shadow(el, ACTIVE_BUTTON))).toBe('Source')
    })

    it('keeps the open tab when another one unmounts', async () => {
      const el = await mountTabs(DOCK)
      tabButton(el, 'Console').click()
      await settle(el)

      panels(el)[2].remove()
      await nextTask()
      await settle(el)

      expect(activePanels(el)).toEqual(['Console'])
    })
  })

  describe('switching tabs', () => {
    it('opens the tab whose button is clicked', async () => {
      const el = await mountTabs(DOCK)

      tabButton(el, 'Console').click()
      await settle(el)

      expect(text(shadow(el, ACTIVE_BUTTON))).toContain('Console')
      expect(activePanels(el)).toEqual(['Console'])
    })

    it('marks only one button active at a time', async () => {
      const el = await mountTabs(DOCK)

      tabButton(el, 'Errors').click()
      await settle(el)

      expect(shadowAll(el, ACTIVE_BUTTON)).toHaveLength(1)
      expect(activePanels(el)).toEqual(['Errors'])
    })

    it('opens the tab named by an open-dock-tab request', async () => {
      const el = await mountTabs(DOCK)

      openTab('Errors')
      await settle(el)

      expect(text(shadow(el, ACTIVE_BUTTON))).toContain('Errors')
      expect(activePanels(el)).toEqual(['Errors'])
    })

    it('ignores an open-dock-tab request for a label it does not own', async () => {
      const el = await mountTabs(DOCK)

      openTab('A11y')
      await settle(el)

      expect(activePanels(el)).toEqual(['Source'])
    })

    it('ignores an open-dock-tab request carrying no label', async () => {
      const el = await mountTabs(DOCK)

      openTab()
      await settle(el)

      expect(activePanels(el)).toEqual(['Source'])
    })

    it('stops answering open-dock-tab once it leaves the page', async () => {
      const el = await mountTabs(DOCK)
      el.remove()

      openTab('Errors')

      expect(activePanels(el)).toEqual(['Source'])
    })
  })

  describe('count badges', () => {
    it("shows each tab's count next to its label", async () => {
      const el = await mountTabs(DOCK)

      // Derived from the same specs the children were built from, so a bar that
      // badged the wrong tab — or dropped the filter — fails here.
      expect(texts(el, BADGE)).toEqual(
        DOCK.filter((tab) => tab.badge).map((tab) => String(tab.badge))
      )
      expect(texts(el, BADGE)).toEqual(['4', '2'])
    })

    it('leaves a tab without a count unbadged', async () => {
      // The workbench leaves `.badge` off Source/Log/A11y entirely.
      const el = await mountTabs([{ label: 'Source' }])

      expect(panels(el)[0].badge).toBe(undefined)
      expect(shadowAll(el, BADGE)).toHaveLength(0)
    })

    it('leaves a tab counting zero unbadged', async () => {
      // `.badge="${this.consoleLogs?.length || 0}"` — an empty panel really does
      // report 0 rather than leaving the count off.
      const el = await mountTabs([{ label: 'Console', badge: 0 }])

      expect(shadowAll(el, BADGE)).toHaveLength(0)
    })

    it('badges a count written as an attribute as well', async () => {
      // Only `badgeTone` arrives as an attribute today, but the count survives
      // Lit's converter either way — see tab.test.ts for that conversion.
      const el = await mountTabs([{ label: 'Console' }])

      panels(el)[0].setAttribute('badge', '9')
      await badgesShown(el)

      expect(texts(el, BADGE)).toEqual(['9'])
    })

    it('tints the count of a danger tab', async () => {
      const el = await mountTabs(DOCK)

      expect(
        shadow(el, `${BADGE}--danger`)?.previousElementSibling?.textContent
      ).toBe('Errors')
      expect(shadowAll(el, `${BADGE}--danger`)).toHaveLength(1)
    })

    it('keeps the marker under the open tab when a count before it grows', async () => {
      const el = await mountTabs([
        { label: 'Log' },
        { label: 'Network', active: true }
      ])
      const strip = shadow<HTMLElement>(el, '[role="tablist"]')!
      const marker = () => parseFloat(strip.style.getPropertyValue('--pill-x'))
      const open = shadow<HTMLElement>(el, ACTIVE_BUTTON)!
      await browser.waitUntil(() => marker() === open.offsetLeft)
      const before = open.offsetLeft

      panels(el)[0].badge = 12345

      await browser.waitUntil(() => open.offsetLeft > before)
      await browser.waitUntil(() => marker() === open.offsetLeft)
    })

    it('picks up a count that changes after the strip rendered', async () => {
      const el = await mountTabs([{ label: 'Console', badge: 0 }])

      panels(el)[0].badge = 7
      await badgesShown(el)

      expect(texts(el, BADGE)).toEqual(['7'])
    })
  })

  describe('remembering the open tab', () => {
    it('remembers the tab opened under its cache id', async () => {
      const el = await mountTabs(DOCK, { cacheId: CACHE_ID })

      tabButton(el, 'Console').click()

      expect(localStorage.getItem(CACHE_ID)).toBe('Console')
    })

    it('reopens the remembered tab on the next mount', async () => {
      localStorage.setItem(CACHE_ID, 'Console')

      const el = await mountTabs(DOCK, { cacheId: CACHE_ID })

      expect(activePanels(el)).toEqual(['Console'])
    })

    it('never opens on Errors because it was open before', async () => {
      const el = await mountTabs(DOCK, { cacheId: CACHE_ID })
      tabButton(el, 'Console').click()
      tabButton(el, 'Errors').click()
      expect(localStorage.getItem(CACHE_ID)).toBe('Console')

      localStorage.setItem(CACHE_ID, 'Errors')
      const next = await mountTabs(DOCK, { cacheId: CACHE_ID })
      expect(activePanels(next)).toEqual(['Source'])
    })

    it('goes back to Source when the last error is gone, but shows an empty list to who asks', async () => {
      const el = await mountTabs(DOCK, { cacheId: CACHE_ID })
      const errors = panels(el)[2]
      tabButton(el, 'Errors').click()

      errors.badge = 0
      await badgesShown(el)
      expect(activePanels(el)).toEqual(['Source'])

      tabButton(el, 'Errors').click()
      await badgesShown(el)
      expect(activePanels(el)).toEqual(['Errors'])
    })

    it('stays on another tab when the last error is gone', async () => {
      const el = await mountTabs(DOCK, { cacheId: CACHE_ID })
      tabButton(el, 'Console').click()

      panels(el)[2].badge = 0
      await badgesShown(el)

      expect(activePanels(el)).toEqual(['Console'])
    })

    it('opens the first tab when the remembered one is not rendered', async () => {
      // A dock that remembered `Compare` and mounts without a baseline: the
      // remembered label names no tab, so the first one takes over.
      localStorage.setItem(CACHE_ID, 'Compare')

      const el = await mountTabs(DOCK, { cacheId: CACHE_ID })

      expect(activePanels(el)).toEqual(['Source'])
      expect(text(shadow(el, ACTIVE_BUTTON))).toBe('Source')
    })

    it('prefers the remembered tab over the child that claims to be active', async () => {
      localStorage.setItem(CACHE_ID, 'Console')

      const el = await mountTabs(
        [{ label: 'Source', active: true }, { label: 'Console' }],
        { cacheId: CACHE_ID }
      )

      expect(activePanels(el)).toEqual(['Console'])
    })

    it('remembers nothing without a cache id', async () => {
      const el = await mountTabs(DOCK)

      tabButton(el, 'Console').click()

      expect(localStorage.getItem(CACHE_ID)).toBe(null)
    })
  })

  describe('the player dock’s address link', () => {
    const LINK_EVENTS = [DOCK_TABS_READY_EVENT, DOCK_TAB_CHANGE_EVENT] as const
    let heard: string[] = []
    const hear = (event: Event) =>
      heard.push(
        event.type === DOCK_TAB_CHANGE_EVENT
          ? `change:${(event as CustomEvent<string>).detail}`
          : 'ready'
      )
    beforeEach(() => {
      heard = []
      LINK_EVENTS.forEach((type) => window.addEventListener(type, hear))
    })
    afterEach(() =>
      LINK_EVENTS.forEach((type) => window.removeEventListener(type, hear))
    )

    it('announces it is ready once built, without announcing the remembered tab', async () => {
      localStorage.setItem(CACHE_ID, 'Console')

      const el = await mountTabs(DOCK, { cacheId: CACHE_ID, linked: true })

      expect(activePanels(el)).toEqual(['Console'])
      expect(heard).toEqual(['ready'])
    })

    it('announces each tab opened after that', async () => {
      const el = await mountTabs(DOCK, { linked: true })

      tabButton(el, 'Console').click()
      openTab('Errors')

      expect(heard).toEqual(['ready', 'change:Console', 'change:Errors'])
    })

    it('opens a linked tab by its lower-case name without remembering it', async () => {
      localStorage.setItem(CACHE_ID, 'Console')
      const el = await mountTabs(DOCK, { cacheId: CACHE_ID, linked: true })

      window.dispatchEvent(
        new CustomEvent(OPEN_DOCK_TAB_EVENT, {
          detail: { label: 'errors', linked: true }
        })
      )
      await settle(el)

      expect(activePanels(el)).toEqual(['Errors'])
      expect(localStorage.getItem(CACHE_ID)).toBe('Console')
    })

    it('ignores a linked tab it does not render', async () => {
      const el = await mountTabs(DOCK, { linked: true })

      window.dispatchEvent(
        new CustomEvent(OPEN_DOCK_TAB_EVENT, {
          detail: { label: 'network', linked: true }
        })
      )
      await settle(el)

      expect(activePanels(el)).toEqual(['Source'])
    })

    it('announces nothing and follows no link unless linked', async () => {
      const el = await mountTabs(DOCK)

      tabButton(el, 'Console').click()
      window.dispatchEvent(
        new CustomEvent(OPEN_DOCK_TAB_EVENT, {
          detail: { label: 'errors', linked: true }
        })
      )
      await settle(el)

      expect(activePanels(el)).toEqual(['Console'])
      expect(heard).toEqual([])
    })
  })

  it('scrolls a strip too narrow for its tabs to the one opened', async () => {
    const el = await mountTabs(DOCK)
    el.style.width = '120px'
    const strip = shadow<HTMLElement>(el, '[role="tablist"]')!
    const last = DOCK[DOCK.length - 1].label

    tabButton(el, last).click()
    await settle(el)

    const { left, right } = strip.getBoundingClientRect()
    const tab = tabButton(el, last).getBoundingClientRect()
    expect(strip.scrollLeft).toBeGreaterThan(0)
    expect(tab.right).toBeLessThanOrEqual(right + 1)
    expect(tab.left).toBeGreaterThanOrEqual(left - 1)
  })
})
