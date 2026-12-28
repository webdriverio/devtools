// The test tree as the run's action list: every action under the row of the
// test that ran it, and the rows above the list pinned while it scrolls.

import type { CommandLog } from '@wdio/devtools-shared'

import '@components/sidebar/explorer.js'
import type { DevtoolsSidebarExplorer } from '@components/sidebar/explorer.js'
import type { ExplorerTestEntry } from '@components/sidebar/test-suite.js'
import { TREE_ROW_HEIGHT } from '@components/sidebar/test-suite.js'
import { PINNED_ROWS } from '@/controller/constants.js'
import type { DevtoolsActions } from '@components/workbench/actions.js'
import {
  commandContext,
  mutationContext,
  suiteContext
} from '@/controller/context.js'
import type { SuiteStatsFragment } from '@/controller/types.js'

import { commandLog, documentLoaded } from '../../support/builders.js'
import { mountWithContext, settle } from '../../support/mount.js'
import { shadow, shadowAll, text } from '../../support/queries.js'
import { mixedStateRun, nestedRun } from '../fixtures.js'

const ENTRY = 'wdio-test-entry'
const COMMAND_ROW = 'wdio-devtools-command-item'
const MUTATION_ROW = 'wdio-devtools-mutation-item'
const OUTSIDE = 'section[aria-label="Actions outside a test"]'
const ROW = 'section.row'

type CommandRowElement = HTMLElementTagNameMap[typeof COMMAND_ROW]

const { passing, failing } = mixedStateRun

async function mountTree(
  registry: Record<string, SuiteStatsFragment>[],
  commands: CommandLog[],
  mutations: TraceMutation[] = []
): Promise<DevtoolsSidebarExplorer> {
  const explorer = await mountWithContext<DevtoolsSidebarExplorer>(
    'wdio-devtools-sidebar-explorer',
    [
      { context: suiteContext, value: registry },
      { context: commandContext, value: commands },
      { context: mutationContext, value: mutations }
    ]
  )
  await settle(explorer)
  for (const row of shadowAll<ExplorerTestEntry>(explorer, ENTRY)) {
    await settle(row)
  }
  for (const list of shadowAll<DevtoolsActions>(
    explorer,
    'wdio-devtools-actions'
  )) {
    await settle(list)
  }
  return explorer
}

/** The action list a row holds, as a child of the row itself. */
function actionsOf(
  explorer: DevtoolsSidebarExplorer,
  uid: string
): DevtoolsActions | null {
  return shadow<DevtoolsActions>(
    explorer,
    `${ENTRY}[uid="${uid}"] > wdio-devtools-actions`
  )
}

const commandNames = (list: DevtoolsActions | null) =>
  list
    ? shadowAll<CommandRowElement>(list, COMMAND_ROW).map(
        (row) => row.entry?.command
      )
    : []

const row = (explorer: DevtoolsSidebarExplorer, uid: string) => {
  const found = shadow<ExplorerTestEntry>(explorer, `${ENTRY}[uid="${uid}"]`)
  if (!found) {
    throw new Error(`no row rendered for uid "${uid}"`)
  }
  return found
}

describe('wdio-devtools-sidebar-explorer actions', () => {
  const login = commandLog({
    command: 'url',
    timestamp: 1000,
    testUid: passing.uid
  })
  const submit = commandLog({
    command: 'click',
    timestamp: 1200,
    testUid: failing.uid
  })
  const check = commandLog({
    command: 'getText',
    timestamp: 1300,
    testUid: passing.uid
  })

  it("lists each action under its own test's row", async () => {
    const explorer = await mountTree(mixedStateRun.registry, [
      login,
      submit,
      check
    ])

    expect(commandNames(actionsOf(explorer, passing.uid))).toEqual([
      'url',
      'getText'
    ])
    expect(commandNames(actionsOf(explorer, failing.uid))).toEqual(['click'])
    expect(shadowAll(explorer, OUTSIDE)).toHaveLength(0)
  })

  it('gives a test with actions a control to fold them away', async () => {
    const explorer = await mountTree(mixedStateRun.registry, [login])

    expect(row(explorer, passing.uid).hasAttribute('has-children')).toBe(true)
    expect(row(explorer, failing.uid).hasAttribute('has-children')).toBe(false)
  })

  it('lists a document load with the test whose command opened it', async () => {
    const page = documentLoaded('https://the-internet.herokuapp.com/login', {
      timestamp: 950
    })
    const explorer = await mountTree(mixedStateRun.registry, [login], [page])

    const list = actionsOf(explorer, passing.uid)
    expect(list && shadowAll(list, MUTATION_ROW)).toHaveLength(1)
  })

  it('keeps actions of no test in the tree apart, before the tests they preceded', async () => {
    const setup = commandLog({ command: 'navigateTo', timestamp: 500 })
    const explorer = await mountTree(mixedStateRun.registry, [setup, login])

    const outside = shadow(explorer, OUTSIDE)
    const list = outside?.querySelector<DevtoolsActions>(
      'wdio-devtools-actions'
    )
    expect(commandNames(list ?? null)).toEqual(['navigateTo'])
    // Listed above the first test, since it ran before any of them.
    const order = shadowAll(explorer, `${OUTSIDE}, ${ENTRY}`)
    expect(order[0]).toBe(outside)
  })

  it("hides a filtered-out test's actions with it", async () => {
    const explorer = await mountTree(mixedStateRun.registry, [login, submit])

    window.dispatchEvent(
      new CustomEvent('app-test-filter', {
        detail: { filterQuery: failing.title }
      })
    )
    await settle(explorer)

    expect(actionsOf(explorer, passing.uid)).toBeNull()
    expect(shadowAll(explorer, OUTSIDE)).toHaveLength(0)
    window.dispatchEvent(
      new CustomEvent('app-test-filter', { detail: { filterQuery: '' } })
    )
  })

  it('renders an empty scope as nothing rather than the empty-run placeholder', async () => {
    const list = document.createElement(
      'wdio-devtools-actions'
    ) as DevtoolsActions
    list.scope = { commands: [], mutations: [], gapOf: new Map(), timeline: [] }
    document.body.append(list)
    await settle(list)

    expect(shadowAll(list, 'wdio-devtools-placeholder')).toHaveLength(0)
    expect(list.hasAttribute('scoped')).toBe(true)
    list.remove()
  })

  describe('one list per test, one selection', () => {
    const traced = [login, submit, check].map((command) => ({
      ...command,
      callSource: `login.e2e.ts:${command.timestamp}:5`
    }))
    const activeRows = (explorer: DevtoolsSidebarExplorer) =>
      shadowAll<DevtoolsActions>(explorer, 'wdio-devtools-actions').flatMap(
        (list) => shadowAll(list, '[active]')
      )
    async function sourceJumps(
      explorer: DevtoolsSidebarExplorer,
      act: () => void
    ): Promise<string[]> {
      const jumps: string[] = []
      const listener = (event: Event) =>
        jumps.push(
          (event as CustomEvent<{ callSource: string }>).detail.callSource
        )
      window.addEventListener('app-source-track', listener)
      act()
      window.removeEventListener('app-source-track', listener)
      for (const list of shadowAll<DevtoolsActions>(
        explorer,
        'wdio-devtools-actions'
      )) {
        await settle(list)
      }
      return jumps
    }

    it("lights only the run's current action while the screencast plays", async () => {
      const explorer = await mountTree(mixedStateRun.registry, traced)

      // Past every action: each test has a last row that already ended, but
      // only the run's latest one is current.
      const jumps = await sourceJumps(explorer, () =>
        window.dispatchEvent(
          new CustomEvent('app-screencast-progress', {
            detail: { time: 5000 }
          })
        )
      )

      expect(jumps).toEqual([traced[2].callSource])
      expect(activeRows(explorer)).toHaveLength(1)
    })

    it('marks and follows a selected action once, in the list that holds it', async () => {
      const explorer = await mountTree(mixedStateRun.registry, traced)

      const jumps = await sourceJumps(explorer, () =>
        window.dispatchEvent(
          new CustomEvent('show-command', {
            detail: { command: traced[1] }
          })
        )
      )

      expect(jumps).toEqual([traced[1].callSource])
      expect(activeRows(explorer)).toHaveLength(1)
    })
  })

  it('opens a folded test when one of its actions is selected', async () => {
    const explorer = await mountTree(mixedStateRun.registry, [login, submit])
    const folded = row(explorer, failing.uid)
    folded.toggleAttribute('is-collapsed', true)
    await settle(folded)

    window.dispatchEvent(
      new CustomEvent('show-command', {
        detail: { command: submit }
      })
    )
    await settle(actionsOf(explorer, failing.uid)!)
    await settle(folded)

    expect(folded.hasAttribute('is-collapsed')).toBe(false)
    expect(row(explorer, passing.uid).hasAttribute('is-collapsed')).toBe(false)
  })

  it("shows one row's name in full across every test's list", async () => {
    const explorer = await mountTree(mixedStateRun.registry, [login, submit])
    const clickRow = async (uid: string) => {
      const list = actionsOf(explorer, uid)!
      shadow<HTMLButtonElement>(shadow(list, COMMAND_ROW)!, 'button')!.click()
      for (const each of shadowAll<DevtoolsActions>(
        explorer,
        'wdio-devtools-actions'
      )) {
        await settle(each)
      }
    }

    await clickRow(passing.uid)
    await clickRow(failing.uid)

    const revealed = shadowAll<DevtoolsActions>(
      explorer,
      'wdio-devtools-actions'
    ).flatMap((list) => shadowAll(list, `${COMMAND_ROW}[revealed]`))
    expect(revealed).toHaveLength(1)
  })

  it('lists the actions that ran before any suite arrived', async () => {
    const explorer = await mountWithContext<DevtoolsSidebarExplorer>(
      'wdio-devtools-sidebar-explorer',
      [
        { context: suiteContext, value: undefined },
        { context: commandContext, value: [login] },
        { context: mutationContext, value: [] }
      ]
    )
    await settle(explorer)
    const list = shadow(explorer, OUTSIDE)?.querySelector<DevtoolsActions>(
      'wdio-devtools-actions'
    )
    if (list) {
      await settle(list)
    }

    expect(commandNames(list ?? null)).toEqual(['url'])
  })

  it('moves the highlight with an action that moves to another list', async () => {
    const lists = [0, 1].map(() => {
      const list = document.createElement(
        'wdio-devtools-actions'
      ) as DevtoolsActions
      document.body.append(list)
      return list
    })
    const scope = (commands: CommandLog[]) => ({
      commands,
      mutations: [],
      gapOf: new Map(),
      timeline: commands
    })
    lists[0].scope = scope([login])
    lists[1].scope = scope([])
    await Promise.all(lists.map(settle))
    window.dispatchEvent(
      new CustomEvent('show-command', {
        detail: { command: login }
      })
    )
    await Promise.all(lists.map(settle))

    // The tree learns the step's times and the action moves under the step.
    lists[0].scope = scope([])
    lists[1].scope = scope([login])
    await Promise.all(lists.map(settle))

    expect(lists.map((list) => shadowAll(list, '[active]').length)).toEqual([
      0, 1
    ])
    lists.forEach((list) => list.remove())
  })

  it("leaves a list rebuilt after playback moved on without the old selection's highlight", async () => {
    const lists = [0, 1].map(() => {
      const list = document.createElement(
        'wdio-devtools-actions'
      ) as DevtoolsActions
      document.body.append(list)
      return list
    })
    const timeline = [login, submit]
    const scope = (commands: CommandLog[]) => ({
      commands,
      mutations: [],
      gapOf: new Map(),
      timeline
    })
    lists[0].scope = scope([login])
    lists[1].scope = scope([submit])
    await Promise.all(lists.map(settle))
    window.dispatchEvent(
      new CustomEvent('show-command', {
        detail: { command: login }
      })
    )
    window.dispatchEvent(
      new CustomEvent('app-screencast-progress', {
        detail: { time: submit.timestamp }
      })
    )
    await Promise.all(lists.map(settle))

    // A filter drops the first test and brings it back: its list gets a new scope.
    lists[0].scope = scope([login])
    await Promise.all(lists.map(settle))

    expect(lists.map((list) => shadowAll(list, '[active]').length)).toEqual([
      0, 1
    ])
    lists.forEach((list) => list.remove())
  })

  describe('spec files and row summaries', () => {
    it('lists each spec file as the top row, holding its suites, with no run of its own', async () => {
      const explorer = await mountTree(mixedStateRun.registry, [])
      const file = shadow<ExplorerTestEntry>(explorer, `${ENTRY}[file-row]`)!

      expect(file.labelText).toBe('checkout.e2e.ts')
      expect(file.hasAttribute('root')).toBe(true)
      expect(
        file
          .querySelector(`:scope > wdio-test-suite > ${ENTRY}`)
          ?.getAttribute('uid')
      ).toBe(mixedStateRun.suite.uid)
      expect(
        shadowAll(file, 'nav.row-actions button:has(icon-mdi-play)')
      ).toHaveLength(0)
      expect(shadowAll(file, 'icon-mdi-file-code-outline')).toHaveLength(1)
    })

    it("tells a test's time at the right of its row, and nothing on a suite's", async () => {
      const timed = {
        ...mixedStateRun.suite,
        tests: [{ ...passing, start: new Date(1000), end: new Date(3400) }]
      }
      const explorer = await mountTree([{ [timed.uid]: timed }], [])

      const meta = (uid: string) => shadow(row(explorer, uid), '.meta')
      expect(text(meta(passing.uid))).toBe('2.40s')
      expect(meta(mixedStateRun.suite.uid)).toBeNull()
    })
  })

  describe('pinned rows', () => {
    /** Enough actions under the last test that the tree scrolls well past its row. */
    const longTest = Array.from({ length: 30 }, (_, i) =>
      commandLog({
        command: `step${i}`,
        timestamp: 2000 + i,
        testUid: nestedRun.rejectsBadPassword.uid
      })
    )
    const rowTop = (explorer: DevtoolsSidebarExplorer, uid: string) =>
      shadow<HTMLElement>(row(explorer, uid), ROW)!.getBoundingClientRect().top
    const nextFrame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const pinnedLabels = (explorer: DevtoolsSidebarExplorer) =>
      shadowAll(explorer, '.pinned-row .pinned-label').map((label) =>
        text(label)
      )

    async function scrolled(to: (scroller: HTMLElement) => number) {
      const explorer = await mountTree(nestedRun.registry, longTest)
      explorer.style.height = '320px'
      await settle(explorer)
      const scroller = shadow<HTMLElement>(
        explorer,
        'wdio-test-suite:not([slot])'
      )!
      scroller.scrollTop = to(scroller)
      // One frame for the scroll to be read, one for the pinned rows to render.
      await nextFrame()
      await nextFrame()
      await settle(explorer)
      return { explorer, scroller }
    }

    it('leaves every row where it sits until the tree scrolls', async () => {
      const explorer = await mountTree(nestedRun.registry, longTest)

      const tops = [
        nestedRun.feature.uid,
        nestedRun.scenario.uid,
        nestedRun.signsIn.uid,
        nestedRun.rejectsBadPassword.uid
      ].map((uid) => rowTop(explorer, uid))
      tops.slice(1).forEach((top, i) => {
        expect(top - tops[i]).toBeGreaterThanOrEqual(TREE_ROW_HEIGHT)
      })
      expect(pinnedLabels(explorer)).toEqual([])
    })

    it(`pins the rows holding what is in view, folding the outer ones past ${PINNED_ROWS}`, async () => {
      const { explorer } = await scrolled((s) => s.scrollHeight)

      // file › feature › scenario › test is four deep, so the file and feature share the first row.
      expect(pinnedLabels(explorer)).toEqual([
        'checkout.e2e.ts › Login feature',
        'Sign in',
        'rejects a bad password'
      ])
    })

    it('scrolls back to a row when its pinned row is clicked', async () => {
      const { explorer, scroller } = await scrolled((s) => s.scrollHeight)
      const [, scenario] = shadowAll<HTMLButtonElement>(explorer, '.pinned-go')

      scenario.click()
      await nextFrame()

      // Just below the file and feature, which pin above it.
      expect(rowTop(explorer, nestedRun.scenario.uid)).toBeCloseTo(
        scroller.getBoundingClientRect().top + 2 * TREE_ROW_HEIGHT,
        0
      )
      // Focus moves to the row itself, not to the page, as the pinned button unpins.
      expect(
        row(explorer, nestedRun.scenario.uid).shadowRoot?.activeElement
          ?.localName
      ).toBe('button')
    })

    // Regression: the copy of a row was one plain button, with none of the row's own.
    it("has its row's buttons under the pointer, and they act on that row", async () => {
      const { explorer } = await scrolled((s) => s.scrollHeight)
      const [, scenario] = shadowAll<HTMLElement>(explorer, '.pinned-row')
      const [run] = scenario.querySelectorAll<HTMLElement>(
        '.row-actions button'
      )
      expect(getComputedStyle(run).visibility).toBe('hidden')
      await $(scenario).moveTo()
      expect(getComputedStyle(run).visibility).toBe('visible')

      const asked: string[] = []
      explorer.addEventListener(
        'app-test-run',
        (event) => {
          event.stopImmediatePropagation()
          asked.push((event as CustomEvent<{ uid: string }>).detail.uid)
        },
        { capture: true }
      )
      run.click()
      expect(asked).toEqual([nestedRun.scenario.uid])
    })

    it('folds its row from the pinned copy, and stays at it', async () => {
      const { explorer } = await scrolled((s) => s.scrollHeight)
      const [, scenario] = shadowAll<HTMLElement>(explorer, '.pinned-row')
      scenario.querySelector<HTMLElement>('[title="Collapse"]')!.click()
      await settle(explorer)
      expect(row(explorer, nestedRun.scenario.uid).isCollapsed).toBe(true)
      expect(
        row(explorer, nestedRun.scenario.uid).shadowRoot?.activeElement
      ).not.toBeNull()
    })

    it('shows what its row says now: a pinned test that starts to run can be stopped', async () => {
      const { explorer } = await scrolled((s) => s.scrollHeight)
      const last = () => shadowAll<HTMLElement>(explorer, '.pinned-row')[2]
      expect(last().querySelector('[title="Stop run"]')).toBeNull()
      row(explorer, nestedRun.rejectsBadPassword.uid).state = 'running'
      explorer.requestUpdate()
      await browser.waitUntil(() => last().querySelector('[title="Stop run"]'))
    })

    it('scrolls a focused or selected row clear of the pinned rows', async () => {
      const explorer = await mountTree(nestedRun.registry, [])
      const scroller = shadow<HTMLElement>(
        explorer,
        'wdio-test-suite:not([slot])'
      )!

      expect(getComputedStyle(scroller).scrollPaddingTop).toBe(
        `${PINNED_ROWS * TREE_ROW_HEIGHT}px`
      )
    })
  })
})
