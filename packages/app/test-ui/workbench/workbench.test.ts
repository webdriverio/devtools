// The workbench is the dashboard's right-hand column: a browser pane, the
// actions sidebar, and the dock. It owns no data of its own — every panel it
// mounts reads context — so what it can get wrong is *which* panels exist, and
// the Compare tab is the one that comes and goes. That conditional is the join
// between DataManager publishing a baseline for the selected test and the
// compare panel rendering it; neither end's spec covers it.

import { TraceType, type Metadata } from '@wdio/devtools-shared'

import { collectErrors } from '@components/workbench/errors/collect.js'
import { pairSteps } from '@components/workbench/compare/compareUtils.js'
import type { DevtoolsTabs } from '@components/tabs.js'
import type { DevtoolsWorkbench } from '@components/workbench.js'

import { OPEN_DOCK_TAB_EVENT } from '@/controller/constants.js'

import { settle } from '../support/mount.js'
import { shadow, shadowAll, text, texts } from '../support/queries.js'
import {
  DOCK_CACHE_ID,
  OTHER_TEST_UID,
  SELECTED_TEST_UID,
  SIDEBAR_CACHE_ID,
  SIDEBAR_WIDTH_KEY,
  SPLIT_HEIGHT_KEY,
  UNPRESERVED_TEST_UID,
  baselineMap,
  browserPaneHeight,
  consoleLogs,
  dockTabs,
  dragLiveSplit,
  erroringCommand,
  failingSuites,
  liveCommands,
  mountWorkbench,
  openPanelTags,
  openTabLabels,
  networkRequests,
  preservedAttempt,
  preservedCommands,
  tabLabels
} from './workbench-fixtures.js'
import type { WorkbenchHarness } from './workbench-fixtures.js'

const BROWSER = 'wdio-devtools-browser'
const TIMELINE = 'wdio-devtools-trace-timeline'
const PLAYER_CONTROLS = 'wdio-devtools-trace-player-controls'
const COMPARE_PANEL = 'wdio-devtools-compare'
const TAB_BUTTON = 'nav button'
const TAB_LABEL = 'nav button > span:first-child'
const BADGE = '.tab-badge'
const DANGER_BADGE = '.tab-badge--danger'
const ACTIVE_BUTTON = 'nav button.tab-btn--active'
const SIDEBAR_SECTION = 'section[data-sidebar]'
const RESTORE_SIDEBAR = 'button:has(icon-mdi-arrow-collapse-right)'
const COLLAPSE_SIDEBAR = 'button:has(icon-mdi-arrow-collapse-left)'
const COLLAPSE_DOCK = 'button:has(icon-mdi-arrow-collapse-down)'
const RESTORE_DOCK = 'button:has(icon-mdi-arrow-collapse-up)'
const STEP_ROW = '.step-row'
const EMPTY_STATE = '.empty-state'

/** The dock in live mode. Player mode appends A11y + Transcript, and a baseline
 *  preserved for the selected test appends Compare — both asserted below. */
const LIVE_DOCK = ['Source', 'Log', 'Console', 'Network', 'Errors', 'Metadata']

const SIDEBAR_TABS = ['Actions']

/** Rows the compare panel owes for the fixture pair, computed with the same
 *  pairing function the panel calls — a workbench that wired the panel to the
 *  wrong command stream renders a different number. */
const PAIRED_ROWS = pairSteps(preservedCommands(), liveCommands).length

function button(bar: DevtoolsTabs, label: string): HTMLButtonElement {
  const found = shadowAll<HTMLButtonElement>(bar, TAB_BUTTON).find(
    (candidate) => text(candidate).startsWith(label)
  )
  if (!found) {
    throw new Error(`no tab button rendered for "${label}"`)
  }
  return found
}

async function clickTab(
  harness: WorkbenchHarness,
  bar: DevtoolsTabs,
  label: string
): Promise<void> {
  button(bar, label).click()
  await harness.settleTabs()
}

async function clickInWorkbench(
  harness: WorkbenchHarness,
  selector: string
): Promise<void> {
  const target = shadow<HTMLButtonElement>(harness.workbench, selector)
  if (!target) {
    throw new Error(`the workbench rendered no ${selector}`)
  }
  target.click()
  await harness.settleTabs()
}

/** The count on a tab, or `null` for a tab that carries none. Resolved through
 *  `button()`, which THROWS for a label the dock never rendered — otherwise a
 *  dock that rendered no button at all would read as "present but unbadged" and
 *  the unbadged assertions below would hold for a missing tab. */
const badgeFor = (bar: DevtoolsTabs, label: string): string | null =>
  shadow(button(bar, label), BADGE)?.textContent ?? null

const openTab = (label?: string) =>
  window.dispatchEvent(new CustomEvent('open-dock-tab', { detail: { label } }))

/** The baseline the fixtures preserve, keyed to whichever test asked for it. */
const preservedFor = (uid: string) =>
  baselineMap([uid, preservedAttempt({ testUid: uid })])

/** A drag controller hunts for its slider once more 50ms after it is built, so
 *  a handle the current mode never renders complains just after the mount. */
const DRAG_RETRY_SETTLE = 150

/** Every `console.warn` raised by a mount, up to the drag handles' retry. */
async function warningsWhileMounting(
  mountOne: () => Promise<unknown>
): Promise<string[]> {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  }
  try {
    await mountOne()
    await new Promise<void>((resolve) => setTimeout(resolve, DRAG_RETRY_SETTLE))
  } finally {
    console.warn = original
  }
  return warnings
}

describe('wdio-devtools-workbench', () => {
  describe('default render', () => {
    it('renders the browser pane and both tab bars', async () => {
      const { workbench, dock, sidebar } = await mountWorkbench()

      expect(shadowAll(workbench, BROWSER)).toHaveLength(1)
      expect(dock.getAttribute('cacheId')).toBe(DOCK_CACHE_ID)
      expect(sidebar.getAttribute('cacheId')).toBe(SIDEBAR_CACHE_ID)
    })

    it('docks the live panels in order', async () => {
      const { dock } = await mountWorkbench()

      expect(tabLabels(dock)).toEqual(LIVE_DOCK)
      expect(texts(dock, TAB_LABEL)).toEqual(LIVE_DOCK)
    })

    it('puts the matching panel behind every dock label', async () => {
      const { dock } = await mountWorkbench()

      // A label wired to the wrong panel — or to none — is what this catches.
      expect(
        dockTabs(dock).map((tab) =>
          (tab.firstElementChild?.tagName ?? '').toLowerCase()
        )
      ).toEqual([
        'wdio-devtools-source',
        'wdio-devtools-logs',
        'wdio-devtools-console-logs',
        'wdio-devtools-network',
        'wdio-devtools-errors',
        'wdio-devtools-metadata'
      ])
    })

    it('offers the action list beside the browser', async () => {
      const { sidebar } = await mountWorkbench()

      expect(tabLabels(sidebar)).toEqual(SIDEBAR_TABS)
      expect(openTabLabels(sidebar)).toEqual(['Actions'])
    })

    it('opens the first dock tab', async () => {
      const { dock } = await mountWorkbench()

      expect(openTabLabels(dock)).toEqual(['Source'])
      expect(text(shadow(dock, ACTIVE_BUTTON))).toBe('Source')
    })

    it('renders no player chrome in live mode', async () => {
      const { workbench } = await mountWorkbench()

      expect(shadowAll(workbench, TIMELINE)).toHaveLength(0)
      expect(shadowAll(workbench, PLAYER_CONTROLS)).toHaveLength(0)
    })

    it('leaves the counted tabs unbadged until something is captured', async () => {
      const { dock } = await mountWorkbench()

      // The button count first: "no badges" is only news about badges once the
      // buttons that would carry them are on screen.
      expect(shadowAll(dock, TAB_BUTTON)).toHaveLength(LIVE_DOCK.length)
      expect(shadowAll(dock, BADGE)).toHaveLength(0)
    })
  })

  describe('player mode', () => {
    it('adds the timeline strip and the playback controls', async () => {
      const { workbench } = await mountWorkbench({}, { playerMode: true })

      expect(shadowAll(workbench, TIMELINE)).toHaveLength(1)
      expect(shadowAll(workbench, PLAYER_CONTROLS)).toHaveLength(1)
    })

    it('docks the trace-only panels after the live ones', async () => {
      const { dock } = await mountWorkbench({}, { playerMode: true })

      expect(tabLabels(dock)).toEqual([...LIVE_DOCK, 'A11y', 'Transcript'])
    })

    it('keeps the browser pane and the sidebar', async () => {
      const { workbench, sidebar } = await mountWorkbench(
        {},
        { playerMode: true }
      )

      expect(shadowAll(workbench, BROWSER)).toHaveLength(1)
      expect(tabLabels(sidebar)).toEqual(SIDEBAR_TABS)
    })
  })

  describe('with the actions in the test tree', () => {
    it('renders no action list of its own', async () => {
      const { workbench } = await mountWorkbench({}, { actionsInTree: true })

      expect(shadowAll(workbench, 'wdio-devtools-actions')).toHaveLength(0)
      expect(shadowAll(workbench, SIDEBAR_SECTION)).toHaveLength(0)
      expect(shadowAll(workbench, COLLAPSE_SIDEBAR)).toHaveLength(0)
      expect(shadowAll(workbench, RESTORE_SIDEBAR)).toHaveLength(0)
    })

    it('still docks Metadata with the live panels', async () => {
      const { dock } = await mountWorkbench({}, { actionsInTree: true })

      expect(tabLabels(dock)).toEqual(LIVE_DOCK)
    })

    it('keeps the browser pane and its split handle', async () => {
      const { workbench } = await mountWorkbench({}, { actionsInTree: true })

      expect(shadowAll(workbench, BROWSER)).toHaveLength(1)
      expect(
        shadowAll(workbench, 'button[data-draggable-id].cursor-row-resize')
      ).toHaveLength(1)
    })

    it('mounts without complaining about the action list handle', async () => {
      const warnings = await warningsWhileMounting(() =>
        mountWorkbench({ commands: liveCommands }, { actionsInTree: true })
      )

      expect(warnings).toEqual([])
    })
  })

  describe('switching dock tabs', () => {
    it('shows the panel of the tab that is clicked', async () => {
      const harness = await mountWorkbench()

      await clickTab(harness, harness.dock, 'Network')

      expect(openTabLabels(harness.dock)).toEqual(['Network'])
      expect(text(shadow(harness.dock, ACTIVE_BUTTON))).toContain('Network')
    })

    it('opens the dock tab a component asks for', async () => {
      // The A11y overlay jumps the dock to its own tab this way.
      const harness = await mountWorkbench({}, { playerMode: true })

      openTab('A11y')
      await harness.settleTabs()

      expect(openTabLabels(harness.dock)).toEqual(['A11y'])
    })

    it('ignores a request for a tab the dock does not have', async () => {
      const harness = await mountWorkbench()

      openTab('A11y')
      await harness.settleTabs()

      expect(openTabLabels(harness.dock)).toEqual(['Source'])
    })

    it('leaves the sidebar tab alone when the dock tab changes', async () => {
      const harness = await mountWorkbench()

      await clickTab(harness, harness.dock, 'Errors')

      expect(openTabLabels(harness.sidebar)).toEqual(['Actions'])
    })

    it('remembers the dock tab under its own cache id', async () => {
      const harness = await mountWorkbench()

      await clickTab(harness, harness.dock, 'Console')

      expect(localStorage.getItem(DOCK_CACHE_ID)).toBe('Console')
      expect(localStorage.getItem(SIDEBAR_CACHE_ID)).not.toBe('Console')
    })

    it('reopens the dock tab it remembered', async () => {
      localStorage.setItem(DOCK_CACHE_ID, 'Errors')

      const { dock } = await mountWorkbench()

      expect(openTabLabels(dock)).toEqual(['Errors'])
    })
  })

  describe('dock counts', () => {
    it('counts the console entries on the Console tab', async () => {
      const logs = consoleLogs()
      const { dock } = await mountWorkbench({ consoleLogs: logs })

      expect(badgeFor(dock, 'Console')).toBe(String(logs.length))
    })

    it('counts the network requests on the Network tab', async () => {
      const requests = networkRequests()
      const { dock } = await mountWorkbench({ networkRequests: requests })

      expect(badgeFor(dock, 'Network')).toBe(String(requests.length))
    })

    it('counts the collected errors on the Errors tab', async () => {
      const commands = [...liveCommands, erroringCommand]
      const suites = failingSuites()
      // Derived through the same collector the workbench calls: a count taken
      // from the raw command list instead would miss the de-duplication.
      const expected = collectErrors(commands, suites)
      const { dock } = await mountWorkbench({ commands, suites })

      expect(expected.length).toBeGreaterThan(0)
      expect(badgeFor(dock, 'Errors')).toBe(String(expected.length))
    })

    it('tints the error count and nothing else', async () => {
      const { dock } = await mountWorkbench({
        commands: [erroringCommand],
        suites: failingSuites()
      })

      expect(shadowAll(dock, DANGER_BADGE)).toHaveLength(1)
      expect(
        shadow(dock, DANGER_BADGE)?.previousElementSibling?.textContent
      ).toBe('Errors')
    })

    it('leaves the Errors tab unbadged for a clean run', async () => {
      const { dock } = await mountWorkbench({ commands: liveCommands })

      // Still offered, just uncounted — `badgeFor` throws if the button is gone.
      expect(tabLabels(dock)).toContain('Errors')
      expect(badgeFor(dock, 'Errors')).toBe(null)
    })
  })

  describe('collapsing the panes', () => {
    it('hides the dock and offers a way back', async () => {
      const harness = await mountWorkbench()

      await clickInWorkbench(harness, COLLAPSE_DOCK)

      expect([...harness.dock.classList]).toContain('hidden')
      expect(shadowAll(harness.workbench, RESTORE_DOCK)).toHaveLength(1)
      expect(localStorage.getItem('toolbar')).toBe('true')
    })

    it('starts with the dock collapsed when it was left that way', async () => {
      localStorage.setItem('toolbar', 'true')

      const { dock, workbench } = await mountWorkbench()

      expect([...dock.classList]).toContain('hidden')
      expect(shadowAll(workbench, RESTORE_DOCK)).toHaveLength(1)
    })

    it('opens a collapsed dock when a tab is asked open', async () => {
      localStorage.setItem('toolbar', 'true')
      const { dock, workbench } = await mountWorkbench()

      window.dispatchEvent(
        new CustomEvent(OPEN_DOCK_TAB_EVENT, {
          detail: { label: 'Compare', whenMounted: true, key: 'spec-1' }
        })
      )
      await settle(workbench)

      expect([...dock.classList]).not.toContain('hidden')
      expect(shadowAll(workbench, RESTORE_DOCK)).toHaveLength(0)
      expect(localStorage.getItem('toolbar')).toBe('false')
    })

    it('collapses the actions sidebar to nothing', async () => {
      const harness = await mountWorkbench()

      await clickInWorkbench(harness, COLLAPSE_SIDEBAR)

      expect(
        shadow(harness.workbench, SIDEBAR_SECTION)?.getAttribute('style')
      ).toContain('width:0')
      expect(shadowAll(harness.workbench, RESTORE_SIDEBAR)).toHaveLength(1)
      expect(localStorage.getItem('workbenchSidebar')).toBe('true')
    })

    it('brings the sidebar back', async () => {
      const harness = await mountWorkbench()
      await clickInWorkbench(harness, COLLAPSE_SIDEBAR)

      await clickInWorkbench(harness, RESTORE_SIDEBAR)

      expect(
        shadow(harness.workbench, SIDEBAR_SECTION)?.getAttribute('style')
      ).not.toContain('width:0')
      expect(localStorage.getItem('workbenchSidebar')).toBe('false')
    })
  })

  describe('the resize handles', () => {
    // Each mode renders only its own handles, so the ones it leaves out must
    // stay quiet rather than reporting their missing slider on every mount.
    it('mounts live mode without complaining about the player handles', async () => {
      const warnings = await warningsWhileMounting(() =>
        mountWorkbench({ commands: liveCommands })
      )

      expect(warnings).toEqual([])
    })

    it('mounts player mode without complaining about the live handle', async () => {
      const warnings = await warningsWhileMounting(() =>
        mountWorkbench({ commands: liveCommands }, { playerMode: true })
      )

      expect(warnings).toEqual([])
    })
  })

  // The dock/sidebar COLLAPSE is asserted above; what a resize leaves behind was
  // claimed by the inventory and asserted nowhere. Both keys are cleared between
  // tests by the fixture, so a restored value can only have come from this test.
  describe('remembering a resize', () => {
    /** Visible, but small enough that the split lands clear of both its bounds
     *  (30%/300px of the viewport below, 70% above) on any window the runner
     *  opens — a clamped drag would report no movement at all. */
    const DRAG_DISTANCE = 60
    /** Between `MIN_METATAB_WIDTH` (260) and `ACTIONS_DEFAULT_WIDTH` (360), so a
     *  sidebar that fell back to either bound reads differently. */
    const STORED_SIDEBAR_WIDTH = 300

    it('reopens the split where a drag left it', async () => {
      const first = await mountWorkbench()
      const before = browserPaneHeight(first.workbench)

      await dragLiveSplit(first.workbench, -DRAG_DISTANCE)
      const after = browserPaneHeight(first.workbench)

      expect(after).toBe(before - DRAG_DISTANCE)
      expect(localStorage.getItem(SPLIT_HEIGHT_KEY)).toBe(String(after))

      // A second mount is a fresh page load — no state but storage survives it.
      // `DragController` writes the position with `JSON.stringify` and reads it
      // back with `parseInt`, so the split returns at whole pixels: the sub-pixel
      // is dropped on the way through storage, not by the workbench.
      const second = await mountWorkbench()

      expect(browserPaneHeight(second.workbench)).toBe(Math.trunc(after))
      expect(browserPaneHeight(second.workbench)).not.toBe(before)
    })

    it('reopens the actions sidebar at the width it was left', async () => {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(STORED_SIDEBAR_WIDTH))

      const { workbench } = await mountWorkbench()

      const style =
        shadow(workbench, SIDEBAR_SECTION)?.getAttribute('style') ?? ''
      expect(style).toContain(`flex-basis: ${STORED_SIDEBAR_WIDTH}px`)
      expect(style).toContain(`min-width:${STORED_SIDEBAR_WIDTH}px`)
    })
  })

  describe('the Compare tab', () => {
    it('offers no Compare tab before a baseline is preserved', async () => {
      const { dock, workbench } = await mountWorkbench({
        commands: liveCommands,
        selectedTestUid: SELECTED_TEST_UID
      })

      expect(tabLabels(dock)).toEqual(LIVE_DOCK)
      expect(shadowAll(workbench, COMPARE_PANEL)).toHaveLength(0)
    })

    it('offers no Compare tab while the baseline map is empty', async () => {
      const { dock } = await mountWorkbench({
        baselines: baselineMap(),
        selectedTestUid: SELECTED_TEST_UID
      })

      expect(tabLabels(dock)).toEqual(LIVE_DOCK)
    })

    it('adds the Compare tab once a baseline is preserved', async () => {
      const { dock, workbench } = await mountWorkbench({
        baselines: preservedFor(SELECTED_TEST_UID),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })

      expect(tabLabels(dock)).toEqual([...LIVE_DOCK, 'Compare'])
      expect(shadowAll(workbench, COMPARE_PANEL)).toHaveLength(1)
    })

    it('offers no Compare tab until a test is selected', async () => {
      const { dock, workbench } = await mountWorkbench({
        baselines: preservedFor(SELECTED_TEST_UID),
        commands: liveCommands
      })

      expect(tabLabels(dock)).toEqual(LIVE_DOCK)
      expect(shadowAll(workbench, COMPARE_PANEL)).toHaveLength(0)
    })

    it('leaves the Compare tab uncounted', async () => {
      const { dock } = await mountWorkbench({
        baselines: baselineMap(
          [SELECTED_TEST_UID, preservedAttempt()],
          [OTHER_TEST_UID, preservedAttempt({ testUid: OTHER_TEST_UID })]
        ),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })

      // The tab holds the selected test's comparison and no other, so counting
      // every preserved baseline would contradict what it opens onto.
      expect(tabLabels(dock)).toContain('Compare')
      expect(badgeFor(dock, 'Compare')).toBe(null)
    })

    it('shows the comparison when the tab is clicked', async () => {
      const harness = await mountWorkbench({
        baselines: preservedFor(SELECTED_TEST_UID),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })

      await clickTab(harness, harness.dock, 'Compare')
      const panel = shadow(harness.workbench, COMPARE_PANEL)

      expect(openTabLabels(harness.dock)).toEqual(['Compare'])
      // The panel got both sides through the workbench's own contexts, so it
      // pairs the preserved run against the live one instead of prompting.
      expect(shadowAll(panel!, EMPTY_STATE)).toHaveLength(0)
      expect(shadowAll(panel!, STEP_ROW)).toHaveLength(PAIRED_ROWS)
    })

    it('adds the Compare tab when the baseline arrives after the mount', async () => {
      const harness = await mountWorkbench({
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })
      expect(tabLabels(harness.dock)).toEqual(LIVE_DOCK)

      await harness.publishBaselines(preservedFor(SELECTED_TEST_UID))

      expect(tabLabels(harness.dock)).toEqual([...LIVE_DOCK, 'Compare'])
      expect(texts(harness.dock, TAB_LABEL)).toContain('Compare')
    })

    it('drops the Compare tab when the baseline is cleared', async () => {
      const harness = await mountWorkbench({
        baselines: preservedFor(SELECTED_TEST_UID),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })
      expect(tabLabels(harness.dock)).toContain('Compare')

      await harness.publishBaselines(baselineMap())

      expect(tabLabels(harness.dock)).toEqual(LIVE_DOCK)
      expect(texts(harness.dock, TAB_LABEL)).toEqual(LIVE_DOCK)
      expect(shadowAll(harness.workbench, COMPARE_PANEL)).toHaveLength(0)
    })

    it("keeps the tab when another test's baseline is cleared", async () => {
      const harness = await mountWorkbench({
        baselines: baselineMap(
          [SELECTED_TEST_UID, preservedAttempt()],
          [OTHER_TEST_UID, preservedAttempt({ testUid: OTHER_TEST_UID })]
        ),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })

      await harness.publishBaselines(preservedFor(SELECTED_TEST_UID))

      expect(tabLabels(harness.dock)).toContain('Compare')
      expect(shadowAll(harness.workbench, COMPARE_PANEL)).toHaveLength(1)
    })

    // What the panel renders is the SELECTED test's baseline, so a baseline held
    // for any other test is nothing the tab can show — it would open onto the
    // panel's own "no baseline preserved" prompt.
    it('drops the Compare tab when the baseline belongs to another test', async () => {
      const harness = await mountWorkbench({
        baselines: preservedFor(OTHER_TEST_UID),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })

      expect(tabLabels(harness.dock)).toEqual(LIVE_DOCK)
      expect(shadowAll(harness.workbench, COMPARE_PANEL)).toHaveLength(0)
    })

    it("drops the tab when the selected test's own baseline is cleared", async () => {
      // The panel's Clear button drops exactly this one; another test keeping
      // its baseline must not leave a tab with nothing to compare.
      const harness = await mountWorkbench({
        baselines: baselineMap(
          [SELECTED_TEST_UID, preservedAttempt()],
          [OTHER_TEST_UID, preservedAttempt({ testUid: OTHER_TEST_UID })]
        ),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })

      await harness.publishBaselines(preservedFor(OTHER_TEST_UID))

      expect(tabLabels(harness.dock)).toEqual(LIVE_DOCK)
      expect(shadowAll(harness.workbench, COMPARE_PANEL)).toHaveLength(0)
    })

    it('adds Compare after the trace-only tabs in player mode', async () => {
      const { dock } = await mountWorkbench(
        {
          baselines: preservedFor(SELECTED_TEST_UID),
          selectedTestUid: SELECTED_TEST_UID,
          commands: liveCommands
        },
        { playerMode: true }
      )

      expect(tabLabels(dock)).toEqual([
        ...LIVE_DOCK,
        'A11y',
        'Transcript',
        'Compare'
      ])
    })

    // Dropping the tab that is OPEN has to hand the dock back to a tab it still
    // renders, or the dock shows no panel at all until the user clicks one.
    it('falls back to the first dock tab when the open Compare tab is dropped', async () => {
      const harness = await mountWorkbench({
        baselines: preservedFor(SELECTED_TEST_UID),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })
      await clickTab(harness, harness.dock, 'Compare')

      await harness.publishBaselines(baselineMap())

      expect(openTabLabels(harness.dock)).toEqual(['Source'])
      expect(text(shadow(harness.dock, ACTIVE_BUTTON))).toBe('Source')
    })

    it('falls back to the first dock tab when the remembered one is gone', async () => {
      localStorage.setItem(DOCK_CACHE_ID, 'Compare')

      const { dock } = await mountWorkbench({
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })

      expect(tabLabels(dock)).toEqual(LIVE_DOCK)
      expect(openTabLabels(dock)).toEqual(['Source'])
      expect(text(shadow(dock, ACTIVE_BUTTON))).toBe('Source')
    })
  })

  // The other half of the same join: the baseline map holds still and the
  // SELECTION moves. Preserving auto-selects the preserved test, so this is the
  // step right after it — and the panel only ever renders the selected test's
  // baseline, so the tab has to follow the selection, not just the map.
  // (Today only the preserve auto-select and the popout hand-off publish this
  // context; a sidebar row click updates the explorer's own highlight only.)
  describe('the Compare tab following the selection', () => {
    it('drops the tab when the selection moves to a test with no baseline', async () => {
      const harness = await mountWorkbench({
        baselines: preservedFor(SELECTED_TEST_UID),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })
      expect(tabLabels(harness.dock)).toEqual([...LIVE_DOCK, 'Compare'])

      await harness.publishSelectedTestUid(OTHER_TEST_UID)

      expect(tabLabels(harness.dock)).toEqual(LIVE_DOCK)
      expect(texts(harness.dock, TAB_LABEL)).toEqual(LIVE_DOCK)
      expect(shadowAll(harness.workbench, COMPARE_PANEL)).toHaveLength(0)
    })

    it('brings the tab back when the preserved test is selected again', async () => {
      const harness = await mountWorkbench({
        baselines: preservedFor(SELECTED_TEST_UID),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })
      await harness.publishSelectedTestUid(OTHER_TEST_UID)

      await harness.publishSelectedTestUid(SELECTED_TEST_UID)
      await clickTab(harness, harness.dock, 'Compare')
      const panel = shadow(harness.workbench, COMPARE_PANEL)

      expect(tabLabels(harness.dock)).toEqual([...LIVE_DOCK, 'Compare'])
      // The returning tab opens onto the real pairing, not the panel's own
      // "No baseline preserved." prompt.
      expect(shadowAll(panel!, EMPTY_STATE)).toHaveLength(0)
      expect(shadowAll(panel!, STEP_ROW)).toHaveLength(PAIRED_ROWS)
    })

    it('offers no tab for a test no baseline was ever preserved for', async () => {
      const harness = await mountWorkbench({
        baselines: preservedFor(SELECTED_TEST_UID),
        commands: liveCommands
      })

      await harness.publishSelectedTestUid(UNPRESERVED_TEST_UID)

      expect(tabLabels(harness.dock)).toEqual(LIVE_DOCK)
      expect(shadowAll(harness.workbench, COMPARE_PANEL)).toHaveLength(0)
      expect(openPanelTags(harness.dock)).toEqual(['wdio-devtools-source'])
    })

    it('waits for the other test to be selected before offering its baseline', async () => {
      const harness = await mountWorkbench({
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })

      await harness.publishBaselines(preservedFor(OTHER_TEST_UID))
      expect(tabLabels(harness.dock)).toEqual(LIVE_DOCK)

      await harness.publishSelectedTestUid(OTHER_TEST_UID)
      await clickTab(harness, harness.dock, 'Compare')

      expect(tabLabels(harness.dock)).toEqual([...LIVE_DOCK, 'Compare'])
      expect(
        shadowAll(shadow(harness.workbench, COMPARE_PANEL)!, STEP_ROW)
      ).toHaveLength(PAIRED_ROWS)
    })

    // Same hand-back as clearing the baseline under the open tab: a selection
    // that unmounts the OPEN Compare tab must leave a panel on screen.
    it('falls back to the first dock tab when the selection drops the open Compare tab', async () => {
      const harness = await mountWorkbench({
        baselines: preservedFor(SELECTED_TEST_UID),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })
      await clickTab(harness, harness.dock, 'Compare')
      expect(openTabLabels(harness.dock)).toEqual(['Compare'])

      await harness.publishSelectedTestUid(OTHER_TEST_UID)

      expect(openTabLabels(harness.dock)).toEqual(['Source'])
      expect(openPanelTags(harness.dock)).toEqual(['wdio-devtools-source'])
      expect(text(shadow(harness.dock, ACTIVE_BUTTON))).toBe('Source')
    })

    it('leaves the fallback tab open when the Compare tab returns', async () => {
      const harness = await mountWorkbench({
        baselines: preservedFor(SELECTED_TEST_UID),
        selectedTestUid: SELECTED_TEST_UID,
        commands: liveCommands
      })
      await clickTab(harness, harness.dock, 'Compare')
      await harness.publishSelectedTestUid(OTHER_TEST_UID)

      await harness.publishSelectedTestUid(SELECTED_TEST_UID)

      // The tab is offered again, but re-selecting a test is not a request to
      // jump panels — the dock stays where the fallback left it.
      expect(tabLabels(harness.dock)).toEqual([...LIVE_DOCK, 'Compare'])
      expect(openTabLabels(harness.dock)).toEqual(['Source'])
    })
  })

  /**
   * A portrait capture in a wide row is a narrow strip with the rest backdrop.
   * When the trace says it came off a device the capture gets a column of its
   * own down the right-hand side and the dock sits beside it, so the frame is
   * as tall as the window allows.
   */
  describe('device layout', () => {
    const DEVICE_PANE = 'section[data-device-pane]'
    const IPHONE: Metadata = {
      type: TraceType.Testrunner,
      device: { platform: 'ios', name: 'iPhone 17', version: '18.1' },
      viewport: {
        width: 402,
        height: 874,
        offsetLeft: 0,
        offsetTop: 0,
        scale: 1
      }
    }
    const DESKTOP: Metadata = {
      type: TraceType.Testrunner,
      viewport: {
        width: 1280,
        height: 800,
        offsetLeft: 0,
        offsetTop: 0,
        scale: 1
      }
    }

    const paneOf = (workbench: DevtoolsWorkbench) =>
      shadow(workbench, DEVICE_PANE)

    it('gives a device capture its own column, with the dock beside it', async () => {
      const { workbench, dock } = await mountWorkbench(
        { metadata: IPHONE },
        { playerMode: true }
      )

      const pane = paneOf(workbench)
      expect(pane).toBeTruthy()
      const paneBox = pane!.getBoundingClientRect()
      const dockBox = dock.getBoundingClientRect()

      // Beside, not under: the dock ends where the column begins, and the
      // column is the rightmost thing in the row.
      expect(dockBox.right).toBeCloseTo(paneBox.left, 0)
      expect(paneBox.right).toBeGreaterThanOrEqual(dockBox.right)
      // The dock no longer shares the column's top edge: it sits BELOW the
      // action list, which owns the upper half of that left column. Beside
      // the capture the dock was an unreadable strip once the suite tree had
      // taken the left edge as well.
      expect(dockBox.top).toBeGreaterThan(paneBox.top)
    })

    it('lets the capture fill the whole column', async () => {
      // The reason for the layout. In the stacked layout the capture kept the
      // vertical split's height and an aspect-locked box, so a portrait frame
      // used a fraction of the room; here it takes the column entire.
      const { workbench } = await mountWorkbench(
        { metadata: IPHONE },
        { playerMode: true }
      )
      // Sized deliberately: the pane may not overflow its row, so in an
      // unsized host it correctly collapses to nothing and there is no column
      // to fill. This assertion used to pass only because the pane was rigid
      // and overflowed a zero-width row.
      const host = workbench.parentElement as HTMLElement
      host.style.width = '1400px'
      host.style.height = '900px'
      await workbench.updateComplete
      await new Promise((resolve) => requestAnimationFrame(resolve))

      const pane = paneOf(workbench)!.getBoundingClientRect()
      const capture = shadow(
        paneOf(workbench)!,
        BROWSER
      )!.getBoundingClientRect()
      // Playback rides above the capture INSIDE the column, so the capture
      // fills what the controls leave rather than the whole pane.
      const controls = shadow(paneOf(workbench)!, PLAYER_CONTROLS)
      const controlsHeight = controls
        ? controls.getBoundingClientRect().height
        : 0
      // The selected action's path heads the capture, inside the column too.
      const pathHeight =
        shadow(
          paneOf(workbench)!,
          'wdio-devtools-action-path'
        )?.getBoundingClientRect().height ?? 0
      expect(controlsHeight).toBeGreaterThan(0)
      expect(pathHeight).toBeGreaterThan(0)
      expect(capture.width).toBeCloseTo(pane.width, 1)
      expect(capture.height).toBeCloseTo(
        pane.height - controlsHeight - pathHeight,
        1
      )
    })

    it('leaves a desktop capture in the stacked layout', async () => {
      const { workbench } = await mountWorkbench(
        { metadata: DESKTOP },
        { playerMode: true }
      )

      // Not a better layout in general — only for a capture taller than wide.
      expect(paneOf(workbench)).toBeNull()
      expect(shadowAll(workbench, BROWSER).length).toBeGreaterThan(0)
    })

    it('applies in live mode too, not only in the player', async () => {
      const { workbench } = await mountWorkbench({ metadata: IPHONE })

      expect(paneOf(workbench)).toBeTruthy()
    })

    it('gives the dock the whole column beside the capture when the test tree holds the actions', async () => {
      const { workbench, dock } = await mountWorkbench(
        { metadata: IPHONE },
        { actionsInTree: true }
      )
      const host = workbench.parentElement as HTMLElement
      host.style.width = '1400px'
      host.style.height = '900px'
      await workbench.updateComplete
      await new Promise((resolve) => requestAnimationFrame(resolve))

      expect(paneOf(workbench)).toBeTruthy()
      expect(shadowAll(workbench, SIDEBAR_SECTION)).toHaveLength(0)
      expect(shadowAll(workbench, 'wdio-devtools-actions')).toHaveLength(0)
      // Nothing stacked over the dock: it starts at the top of the row, as the capture does.
      const column = shadow<HTMLElement>(workbench, 'section[data-device-row]')!
      expect(dock.getBoundingClientRect().top).toBeCloseTo(
        column.getBoundingClientRect().top,
        0
      )
    })

    /**
     * The dock must not be sized by its CONTENT. As a flex row item its floor
     * is min-content unless min-width is cleared, so switching to a wide tab
     * (the Network table) grew the dock and shoved the column sideways — only
     * the drag handle may move that boundary.
     *
     * The rule is asserted directly because the symptom is not reproducible
     * here: it needs content wider than the leftover space, and this harness's
     * network fixture fits. The pane-geometry check below is a sanity net, not
     * a proof — it passes with the rule removed.
     */
    it('clears the dock min-width so its content cannot move the column', async () => {
      const { workbench, dock, settleTabs } = await mountWorkbench(
        { metadata: IPHONE, networkRequests: networkRequests() },
        { playerMode: true }
      )

      expect(getComputedStyle(dock).minWidth).toBe('0px')

      // Sized out of flow, because an unsized host makes the geometry below
      // measure the harness. The column is then CONTENT-sized (measured 61px,
      // against 576px — the row minus the capture's basis — once sized), so
      // its width tracks the dock's content and the platform's font metrics,
      // which is the thing being asserted absent; and the workbench overflows
      // the page, so a scrollbar arriving shifts every viewport-relative rect
      // by its width where it takes layout space and by nothing where it
      // overlays. A fixed host is outside the document's scroll area, so it
      // settles both at once.
      const host = workbench.parentElement as HTMLElement
      host.style.position = 'fixed'
      host.style.inset = '0'
      host.style.overflow = 'hidden'
      await workbench.updateComplete
      await new Promise((resolve) => requestAnimationFrame(resolve))

      const before = paneOf(workbench)!.getBoundingClientRect()
      const network = shadowAll<HTMLElement>(dock, '[role="tab"], button').find(
        (el) => text(el).includes('Network')
      )
      network?.click()
      await settleTabs()

      const after = paneOf(workbench)!.getBoundingClientRect()
      expect(after.width).toBeCloseTo(before.width, 1)
      expect(after.left).toBeCloseTo(before.left, 1)
    })

    /**
     * The handle for a pane on the RIGHT sets `right`, so its edge class has to
     * be `right-0` too. With `left-0` — which every horizontal handle used to
     * get — both properties applied and `left` won on a fixed-width absolute
     * box, so this handle pinned itself beside the sidebar's one instead of
     * sitting between the dock and the column.
     *
     * Asserted on the class and the inline property, not on geometry: the
     * harness does not apply Tailwind utilities inside a shadow root, so where
     * an absolutely positioned handle actually lands cannot be measured here.
     */
    /**
     * `#dragVertical` is start-anchored: its stored position is the TOP pane's
     * height. Sizing the DOCK from that value put the handle and the boundary
     * in different places — dragging down moved the handle down while growing
     * the dock upward, so the control stopped tracking what it resizes.
     */
    it('puts the column handle on the boundary it moves', async () => {
      const { workbench } = await mountWorkbench(
        { metadata: IPHONE },
        { playerMode: true }
      )
      const host = workbench.parentElement as HTMLElement
      host.style.width = '1200px'
      host.style.height = '800px'
      await workbench.updateComplete
      await new Promise((resolve) => requestAnimationFrame(resolve))

      const column = shadow(workbench, 'section[data-vertical-resizer-window]')!
      const actions = column.querySelector('section[data-sidebar]')!
      // Scoped to the column: in player mode the timeline strip renders a
      // row-resize handle too, and an unscoped search finds that one first.
      const handle = Array.from(
        column.querySelectorAll<HTMLElement>('button[data-draggable-id]')
      ).find((el) => el.className.includes('cursor-row-resize'))
      expect(handle).toBeTruthy()

      // The handle sits where the action list ends, which is where the dock
      // begins. Within a few pixels: the handle is a grab strip with height.
      const edge = actions.getBoundingClientRect().bottom
      const grip = handle!.getBoundingClientRect()
      expect(Math.abs(grip.top + grip.height / 2 - edge)).toBeLessThan(8)
    })

    it('anchors the column handle to its own edge, not the row start', async () => {
      const { workbench } = await mountWorkbench(
        { metadata: IPHONE },
        { playerMode: true }
      )

      const handle = shadowAll<HTMLElement>(
        workbench,
        'button[data-draggable-id]'
      ).find((el) => (el.getAttribute('style') ?? '').includes('right:'))

      expect(handle).toBeTruthy()
      expect(handle!.className).toContain('right-0')
      expect(handle!.className).not.toContain('left-0')
      expect(handle!.className).toContain('cursor-col-resize')
    })

    it('leaves a LANDSCAPE device capture in the stacked layout', async () => {
      // A rotated device, or an app that only runs landscape. A wide frame in a
      // tall column wastes it, and the column would claim up to 60% of the
      // window from the dock — the same reason a desktop capture stays stacked.
      const { workbench } = await mountWorkbench(
        {
          metadata: {
            ...IPHONE,
            viewport: {
              width: 874,
              height: 402,
              offsetLeft: 0,
              offsetTop: 0,
              scale: 1
            }
          }
        },
        { playerMode: true }
      )

      expect(paneOf(workbench)).toBeNull()
    })

    it('treats a device that reported no viewport as portrait', async () => {
      // Every zip recorded before the viewport was captured, and any session
      // whose read was refused: a device is portrait unless it says otherwise.
      const { workbench } = await mountWorkbench(
        { metadata: { type: TraceType.Testrunner, device: IPHONE.device } },
        { playerMode: true }
      )

      expect(paneOf(workbench)).toBeTruthy()
    })

    it('never overflows the row, however little of it is left', async () => {
      // The pane has a 180px floor but the row is what it must fit inside. A
      // non-shrinking pane overflowed the clipped row, collapsed the dock and
      // put the divider out of reach.
      const { workbench } = await mountWorkbench(
        { metadata: IPHONE },
        { playerMode: true }
      )
      const host = workbench.parentElement as HTMLElement
      host.style.width = '260px'
      host.style.height = '700px'
      await workbench.updateComplete
      await new Promise((resolve) => requestAnimationFrame(resolve))

      const pane = paneOf(workbench)!.getBoundingClientRect()
      const row = paneOf(workbench)!.parentElement!.getBoundingClientRect()
      expect(pane.width).toBeLessThanOrEqual(row.width)
      expect(pane.right).toBeLessThanOrEqual(row.right + 1)
    })

    it('re-derives the column when the metadata changes', async () => {
      // The controller resolves its default during field initialization, before
      // the consumed context has delivered anything, and a later metadata
      // update re-renders the workbench without re-deriving the position — so
      // the column kept a width taken from a shape it no longer has.
      //
      // Two portrait devices of different shapes, because the absolute widths
      // are not predictable here: the derivation reads `window.innerHeight`,
      // and this harness's window is unrelated to the host it mounts into.
      const TALL = {
        ...IPHONE,
        viewport: {
          width: 402,
          height: 874,
          offsetLeft: 0,
          offsetTop: 0,
          scale: 1
        }
      }
      const SQUARISH = {
        ...IPHONE,
        viewport: {
          width: 900,
          height: 1000,
          offsetLeft: 0,
          offsetTop: 0,
          scale: 1
        }
      }
      const { workbench, publishMetadata } = await mountWorkbench(
        { metadata: TALL },
        { playerMode: true }
      )
      const host = workbench.parentElement as HTMLElement
      host.style.width = '1400px'
      host.style.height = '900px'
      await workbench.updateComplete
      const tall = paneOf(workbench)!.getBoundingClientRect().width

      await publishMetadata(SQUARISH)
      await new Promise((resolve) => requestAnimationFrame(resolve))

      // A squarer device needs a wider column for the same height.
      expect(paneOf(workbench)!.getBoundingClientRect().width).toBeGreaterThan(
        tall
      )
    })

    it('leaves the dock room and never collapses below its floor', async () => {
      const { workbench } = await mountWorkbench(
        { metadata: IPHONE },
        { playerMode: true }
      )
      // Sized, or the row measures 0 and there is nothing to be inside of.
      const host = workbench.parentElement as HTMLElement
      host.style.width = '1400px'
      host.style.height = '900px'
      await workbench.updateComplete
      await new Promise((resolve) => requestAnimationFrame(resolve))

      const pane = paneOf(workbench)!.getBoundingClientRect()
      const row = paneOf(workbench)!.parentElement!.getBoundingClientRect()
      expect(pane.width).toBeGreaterThanOrEqual(180)
      expect(pane.width).toBeLessThan(row.width)
      // The default itself is not asserted here: it is derived from
      // `window.innerHeight`, and this harness mounts the workbench in a host
      // whose height is unrelated to the window's. That divergence is exactly
      // what DEVICE_PANE_CHROME_ALLOWANCE biases against, and it is only
      // observable in the running app.
    })
  })
})
