import type { CommandLog, TraceActionChild } from '@wdio/devtools-shared'

import {
  actionGroupsContext,
  commandContext,
  mutationContext
} from '@/controller/context.js'
import { activeSpanAt } from '@components/workbench/active-entry.js'
import {
  entryDuration,
  stepDurations
} from '@components/workbench/actionItems/duration.js'
import '@components/workbench/actions.js'
import type { DevtoolsActions } from '@components/workbench/actions.js'

import { commandLog, documentLoaded } from '../../support/builders.js'
import {
  type ContextValue,
  mountWithContext,
  settle
} from '../../support/mount.js'
import { shadow, shadowAll } from '../../support/queries.js'
import {
  loginActionTree,
  loginTimeline,
  SET_VALUE_PLAYBACK_TIME
} from '../fixtures.js'

const PANEL = 'wdio-devtools-actions'
const COMMAND_ROW = 'wdio-devtools-command-item'
const MUTATION_ROW = 'wdio-devtools-mutation-item'
const GROUP_ROW = 'wdio-devtools-group-item'
const PLACEHOLDER = 'wdio-devtools-placeholder'
// Every rendered row, in list order: the player tree nests a group's rows in a block of their own.
const ROWS = `.timeline :is(${GROUP_ROW}, ${COMMAND_ROW}, ${MUTATION_ROW})`
const ACTIVE_ROW = '[active]'

type CommandRowElement = HTMLElementTagNameMap[typeof COMMAND_ROW]
type MutationRowElement = HTMLElementTagNameMap[typeof MUTATION_ROW]
type GroupRowElement = HTMLElementTagNameMap[typeof GROUP_ROW]
type TimelineEntry = CommandLog | TraceMutation

const { commands, mutations } = loginTimeline

/** The demo target and wall clock of the scenarios built inside this spec: a
 *  document load BEFORE the first command, which the shared fixture has no case
 *  for and which is what separates the two baselines. */
const LOGIN_URL = 'https://the-internet.herokuapp.com/login'
const SECURE_URL = 'https://the-internet.herokuapp.com/secure'
const RUN_START = 1_700_000_000_000

/**
 * A run whose commands are FRAMED by document loads: one before the first
 * command, which moves the baseline an elapsed badge is measured from, and one
 * between two commands, which changes the gap a row without its own execution
 * span falls back to. Both are needed to tell the two timing rules apart — the
 * flat list measures the merged rows, tree mode measures the commands — and the
 * shared fixture has no case where they disagree.
 *
 * Only `navigate` carries a `startTime`, so it is the one row whose duration is
 * its own span in either mode; the other two can only report a gap.
 */
const framedRun = {
  firstLoad: documentLoaded(LOGIN_URL, { timestamp: RUN_START }),
  navigate: commandLog({
    command: 'url',
    args: [LOGIN_URL],
    startTime: RUN_START,
    timestamp: RUN_START + 300
  }),
  readFlash: commandLog({
    command: 'getText',
    args: ['#flash'],
    timestamp: RUN_START + 700
  }),
  secondLoad: documentLoaded(SECURE_URL, { timestamp: RUN_START + 900 }),
  click: commandLog({ command: 'click', timestamp: RUN_START + 1600 })
}

/** One step holding all three commands, marked failed so it opens by default. */
const framedGroups: TraceActionChild[] = [
  {
    group: {
      callId: 'framed-step',
      title: 'When I sign in',
      startTime: RUN_START,
      endTime: RUN_START + 1600,
      failed: true,
      children: [{ commandIndex: 0 }, { commandIndex: 1 }, { commandIndex: 2 }]
    }
  }
]

const framedInputs = {
  commands: [framedRun.navigate, framedRun.readFlash, framedRun.click],
  mutations: [framedRun.firstLoad, framedRun.secondLoad]
}

/**
 * The row order the panel derives: `#sortedEntries` keeps the childList
 * mutations that carry a url, drops the rest, and merges them into the command
 * stream by timestamp. Asserted against the rendered rows first, then reused as
 * the basis for every elapsed/duration expectation below — so those follow the
 * panel's own list rather than a second hand-maintained copy of it.
 */
const mergedOrder: TimelineEntry[] = [
  loginTimeline.url,
  loginTimeline.documentLoad,
  loginTimeline.findInput,
  loginTimeline.setValue,
  loginTimeline.click
]

/** Per-row duration as the panel computes it: the entry's own span when it has
 *  one, else the gap to the next row. */
function durationsFor(entries: TimelineEntry[]): Array<number | undefined> {
  const gaps = stepDurations(entries.map((entry) => entry.timestamp))
  return entries.map((entry, index) => entryDuration(entry, gaps[index]))
}

const elapsedFor = (entries: TimelineEntry[]) =>
  entries.map((entry) => entry.timestamp - entries[0].timestamp)

interface PanelInputs {
  commands?: CommandLog[]
  mutations?: TraceMutation[]
  groups?: TraceActionChild[]
}

async function mountPanel(inputs: PanelInputs = {}): Promise<DevtoolsActions> {
  const contexts: ContextValue[] = [
    { context: commandContext, value: inputs.commands ?? commands },
    { context: mutationContext, value: inputs.mutations ?? mutations }
  ]
  if (inputs.groups) {
    contexts.push({ context: actionGroupsContext, value: inputs.groups })
  }
  const panel = await mountWithContext<DevtoolsActions>(PANEL, contexts)
  await settle(panel)
  return panel
}

const tagsOf = (rows: Element[]) => rows.map((row) => row.tagName.toLowerCase())

const entryOf = (row: Element) =>
  (row as CommandRowElement | MutationRowElement).entry

const durationOf = (row: Element) =>
  (row as CommandRowElement | MutationRowElement).duration

const elapsedOf = (row: Element) =>
  (row as CommandRowElement | MutationRowElement).elapsedTime

const clickRow = (row: Element) =>
  (shadow(row, 'button:not(.toggle)') as HTMLButtonElement | null)?.click()

/** The row showing `entry`, wherever the tree nests it. */
const rowOf = (panel: Element, entry: TimelineEntry) => {
  const found = shadowAll(panel, COMMAND_ROW).find(
    (row) => entryOf(row) === entry
  )
  if (!found) {
    throw new Error(
      `no row rendered for ${String((entry as CommandLog).command)}`
    )
  }
  return found
}

/** Actions of the rows currently showing their label in full. */
const revealedOf = (panel: Element): TimelineEntry[] =>
  shadowAll(panel, `${COMMAND_ROW}[revealed], ${MUTATION_ROW}[revealed]`)
    .map(entryOf)
    .filter((entry): entry is TimelineEntry => Boolean(entry))

describe('wdio-devtools-actions', () => {
  describe('merged timeline', () => {
    it('orders commands and document loads into a single list by timestamp', async () => {
      const panel = await mountPanel()

      expect(shadowAll(panel, ROWS).map(entryOf)).toEqual(mergedOrder)
    })

    it('orders by timestamp whatever order the two streams arrived in', async () => {
      // Capture order is not timeline order: a spec re-run, a replayed slice or
      // a reversed reader would still have to render the same rows.
      const panel = await mountPanel({
        commands: [...commands].reverse(),
        mutations: [...mutations].reverse()
      })

      expect(shadowAll(panel, ROWS).map(entryOf)).toEqual(mergedOrder)
    })

    it('renders a command row per command and a mutation row per document load', async () => {
      const panel = await mountPanel()

      expect(tagsOf(shadowAll(panel, ROWS))).toEqual([
        COMMAND_ROW,
        MUTATION_ROW,
        COMMAND_ROW,
        COMMAND_ROW,
        COMMAND_ROW
      ])
    })

    it('leaves out mutations that are not document loads', async () => {
      const panel = await mountPanel()

      const mutationRows = shadowAll(panel, MUTATION_ROW)
      expect(mutationRows).toHaveLength(1)
      expect(entryOf(mutationRows[0])).toEqual(loginTimeline.documentLoad)
    })

    it('measures elapsed time from the first entry of the merged list', async () => {
      const panel = await mountPanel()

      // Derived from the merged order, so a baseline taken from the run start or
      // from the first COMMAND (rather than the first row) fails here.
      expect(shadowAll(panel, ROWS).map(elapsedOf)).toEqual(
        elapsedFor(mergedOrder)
      )
      expect(shadowAll(panel, ROWS).map(elapsedOf)).toEqual([
        0, 30, 220, 360, 880
      ])
    })

    it('times its rows from a document load that precedes the first command', async () => {
      // Routine rather than a corner case: a command's timestamp is when it
      // ENDED, and a navigation's DOM is captured before `url` returns.
      const load = documentLoaded(LOGIN_URL, { timestamp: RUN_START })
      const navigate = commandLog({
        command: 'url',
        args: [LOGIN_URL],
        timestamp: RUN_START + 300
      })
      const click = commandLog({ command: 'click', timestamp: RUN_START + 800 })

      const panel = await mountPanel({
        commands: [navigate, click],
        mutations: [load]
      })

      // The column stays monotonic from the top row. Timing these rows against
      // the commands alone would badge the document load at -300ms.
      expect(shadowAll(panel, ROWS).map(elapsedOf)).toEqual([0, 300, 800])
    })

    it('announces the offset it displays when a row is clicked', async () => {
      const load = documentLoaded(LOGIN_URL, { timestamp: RUN_START })
      const navigate = commandLog({
        command: 'url',
        args: [LOGIN_URL],
        timestamp: RUN_START + 300
      })
      const panel = await mountPanel({
        commands: [navigate],
        mutations: [load]
      })
      const shown = new Promise<CommandEventProps>((resolve) => {
        window.addEventListener(
          'show-command',
          (event) => resolve(event.detail),
          { once: true }
        )
      })

      clickRow(shadowAll(panel, ROWS)[1])

      // The Log tab's chip shows the number the user clicked. It is measured from
      // this list, so it can differ from what the keyboard and the player's strip
      // announce for the same command — neither of those panes has document-load
      // rows, so they measure the commands they navigate.
      expect(await shown).toEqual({ command: navigate, elapsedTime: 300 })
    })

    it('renders the placeholder while no commands or mutations have arrived', async () => {
      const panel = await mountPanel({ commands: [], mutations: [] })

      expect(shadowAll(panel, PLACEHOLDER)).toHaveLength(1)
      expect(shadowAll(panel, ROWS)).toHaveLength(0)
    })
  })

  describe('row duration', () => {
    it('gives every row the duration the merged timeline derives for it', async () => {
      const panel = await mountPanel()

      // Pins the pairing as well as the values: a row handed its neighbour's gap
      // still renders a plausible badge, and only the whole list catches that.
      expect(shadowAll(panel, ROWS).map(durationOf)).toEqual(
        durationsFor(mergedOrder)
      )
      expect(shadowAll(panel, ROWS).map(durationOf)).toEqual([
        420, 190, 40, 80, 520
      ])
    })

    it("prefers a command's own execution span over the gap to the next entry", async () => {
      const panel = await mountPanel()

      const rows = shadowAll(panel, ROWS)
      // url spans 420ms but is followed by a 30ms gap; setValue spans 80ms and is
      // followed by a 520ms gap.
      expect(durationOf(rows[0])).toBe(420)
      expect(durationOf(rows[3])).toBe(80)
    })

    it('falls back to the gap between entries for rows without a span', async () => {
      const panel = await mountPanel()

      const rows = shadowAll(panel, ROWS)
      expect(durationOf(rows[1])).toBe(190)
      // The last row has no next entry, so it borrows the preceding gap.
      expect(durationOf(rows[4])).toBe(520)
    })
  })

  describe('active row', () => {
    it('marks the clicked command as the only active row', async () => {
      const panel = await mountPanel()

      clickRow(shadowAll(panel, ROWS)[3])
      await settle(panel)

      const active = shadowAll(panel, ACTIVE_ROW)
      expect(active).toHaveLength(1)
      expect(entryOf(active[0])).toEqual(loginTimeline.setValue)
    })

    it('marks the clicked document load as the active row', async () => {
      const panel = await mountPanel()

      clickRow(shadowAll(panel, ROWS)[1])
      await settle(panel)

      const active = shadowAll(panel, ACTIVE_ROW)
      expect(active).toHaveLength(1)
      expect(tagsOf(active)).toEqual([MUTATION_ROW])
      expect(entryOf(active[0])).toEqual(loginTimeline.documentLoad)
    })

    it("announces the clicked command's call source for the source editor", async () => {
      const panel = await mountPanel()

      const tracked = new Promise<string | undefined>((resolve) => {
        window.addEventListener(
          'app-source-track',
          (event) =>
            resolve(
              (event as CustomEvent<{ callSource?: string }>).detail.callSource
            ),
          { once: true }
        )
      })
      clickRow(shadowAll(panel, ROWS)[3])

      expect(await tracked).toBe(loginTimeline.setValue.callSource)
    })

    it('follows screencast playback to the action running at that time', async () => {
      const panel = await mountPanel()

      // The playback position is inside setValue's span and inside no other's —
      // `activeSpanAt` is what the panel resolves it with, so the fixture's claim
      // about that time is asserted rather than assumed.
      expect(activeSpanAt(mergedOrder, SET_VALUE_PLAYBACK_TIME)).toBe(
        loginTimeline.setValue
      )

      window.dispatchEvent(
        new CustomEvent('app-screencast-progress', {
          detail: { time: SET_VALUE_PLAYBACK_TIME }
        })
      )
      await settle(panel)

      const active = shadowAll(panel, ACTIVE_ROW)
      expect(active).toHaveLength(1)
      expect(entryOf(active[0])).toEqual(loginTimeline.setValue)
    })
  })

  describe('tree mode', () => {
    const { groups } = loginActionTree

    it('renders the group tree instead of the merged list when groups are present', async () => {
      const panel = await mountPanel({ groups })

      expect(shadowAll(panel, GROUP_ROW)).toHaveLength(3)
      expect(shadowAll(panel, MUTATION_ROW)).toHaveLength(0)
    })

    it('starts every group expanded, so the trace shows all its actions', async () => {
      const panel = await mountPanel({ groups })

      expect(tagsOf(shadowAll(panel, ROWS))).toEqual([
        GROUP_ROW,
        COMMAND_ROW,
        GROUP_ROW,
        COMMAND_ROW,
        COMMAND_ROW,
        GROUP_ROW,
        COMMAND_ROW
      ])
      expect(
        shadowAll(panel, GROUP_ROW).every((row) => row.hasAttribute('expanded'))
      ).toBe(true)
    })

    it('renders only the commands of expanded groups', async () => {
      const panel = await mountPanel({ groups })

      clickRow(shadowAll(panel, GROUP_ROW)[1])
      await settle(panel)

      expect(shadowAll(panel, COMMAND_ROW).map(entryOf)).toEqual([
        loginTimeline.url
      ])
    })

    it('times a tree row against the commands alone, not the merged list', async () => {
      // Tree mode has no mutation rows, so its gaps and its baseline come from
      // the command stream. Driven with `framedRun`, where that really differs:
      // the load before the first command moves the baseline, and the load
      // between two commands moves the gap. Literal numbers rather than the
      // duration helpers, so the pairing is pinned independently of them.
      const panel = await mountPanel({ ...framedInputs, groups: framedGroups })

      const rows = shadowAll(panel, COMMAND_ROW)
      expect(rows).toHaveLength(3)
      expect(rows.map(elapsedOf)).toEqual([0, 400, 1300])
      expect(rows.map(durationOf)).toEqual([300, 900, 900])
    })

    it('times the same commands by the merged list once the tree is gone', async () => {
      // The other half of the pair: same run, no groups. Every command's numbers
      // move, so a tree row handed these values — or a flat row handed the tree's
      // — fails one of the two specs.
      const panel = await mountPanel(framedInputs)

      const rows = shadowAll(panel, ROWS)
      expect(tagsOf(rows)).toEqual([
        MUTATION_ROW,
        COMMAND_ROW,
        COMMAND_ROW,
        MUTATION_ROW,
        COMMAND_ROW
      ])
      expect(rows.map(elapsedOf)).toEqual([0, 300, 700, 900, 1600])
      expect(rows.map(durationOf)).toEqual([300, 300, 200, 700, 700])
    })

    // One row at a time: every row the user had ever clicked used to stay
    // wrapped, which is the ragged panel the single-line rows were meant to fix.
    it('reflows only the row clicked last', async () => {
      const panel = await mountPanel({ groups })

      clickRow(rowOf(panel, loginTimeline.findInput))
      await settle(panel)
      expect(revealedOf(panel)).toEqual([loginTimeline.findInput])

      clickRow(rowOf(panel, loginTimeline.setValue))
      await settle(panel)

      expect(revealedOf(panel)).toEqual([loginTimeline.setValue])
    })

    it('folds a reflowed row when it is clicked again', async () => {
      const panel = await mountPanel({ groups })

      clickRow(rowOf(panel, loginTimeline.findInput))
      await settle(panel)
      clickRow(rowOf(panel, loginTimeline.findInput))
      await settle(panel)

      expect(revealedOf(panel)).toEqual([])
    })

    // A step row and an action row compete for the same single reveal.
    it('folds a reflowed action when a step row is clicked', async () => {
      const panel = await mountPanel({ groups })

      clickRow(rowOf(panel, loginTimeline.findInput))
      await settle(panel)
      clickRow(shadowAll(panel, ROWS)[0])
      await settle(panel)

      expect(revealedOf(panel)).toEqual([])
      expect(shadowAll(panel, GROUP_ROW)[0].hasAttribute('revealed')).toBe(true)
    })

    it("folds a group's commands away when its row is clicked, and shows them again", async () => {
      const panel = await mountPanel({ groups })

      clickRow(shadowAll(panel, GROUP_ROW)[0])
      await settle(panel)
      const rows = shadowAll(panel, ROWS)
      expect(rows[0].hasAttribute('expanded')).toBe(false)
      expect(tagsOf(rows)).toEqual([
        GROUP_ROW,
        GROUP_ROW,
        COMMAND_ROW,
        COMMAND_ROW,
        GROUP_ROW,
        COMMAND_ROW
      ])

      clickRow(shadowAll(panel, GROUP_ROW)[0])
      await settle(panel)
      expect(entryOf(shadowAll(panel, ROWS)[1])).toEqual(loginTimeline.url)
    })
  })

  // A wait is one row; the commands its condition issued are nested under it.
  describe('rows a command issued', () => {
    const wait = commandLog({
      command: 'waitUntil',
      args: [],
      id: 10,
      startTime: RUN_START,
      timestamp: RUN_START + 500
    })
    const reads = [
      commandLog({
        command: 'getText',
        args: ['#flash'],
        id: 11,
        parentId: 10,
        startTime: RUN_START + 10,
        timestamp: RUN_START + 20
      }),
      commandLog({
        command: 'getText',
        args: ['h2'],
        id: 12,
        parentId: 10,
        startTime: RUN_START + 30,
        timestamp: RUN_START + 40
      })
    ]
    const logout = commandLog({
      command: 'click',
      id: 13,
      timestamp: RUN_START + 600
    })
    const liveInputs = (parent: CommandLog = wait) => ({
      commands: [...reads, parent, logout],
      mutations: []
    })
    const toggle = (row: Element) =>
      shadow(row, '.toggle')?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, composed: true })
      )

    it('lists a passing wait collapsed, its reads hidden', async () => {
      const panel = await mountPanel(liveInputs())

      const rows = shadowAll(panel, ROWS)
      expect(rows.map(entryOf)).toEqual([wait, logout])
      expect(rows[0].hasAttribute('expanded')).toBe(false)
      expect(shadow(rows[0], '.toggle')).toBeTruthy()
      expect(shadow(rows[1], '.toggle')).toBeFalsy()
    })

    it('shows the reads under the wait, indented, once its chevron is clicked', async () => {
      const panel = await mountPanel(liveInputs())

      toggle(shadowAll(panel, ROWS)[0])
      await settle(panel)

      const rows = shadowAll(panel, ROWS)
      expect(rows.map(entryOf)).toEqual([wait, ...reads, logout])
      expect(rows[0].hasAttribute('expanded')).toBe(true)
      expect((rows[1] as HTMLElement).style.paddingLeft).toBe('14px')
      // The chevron toggles; it does not select the wait.
      expect(shadowAll(panel, ACTIVE_ROW)).toHaveLength(0)
    })

    it('opens a failed wait by default', async () => {
      const failed = { ...wait, error: new Error('waitUntil timed out') }
      const panel = await mountPanel(liveInputs(failed))

      expect(shadowAll(panel, ROWS).map(entryOf)).toEqual([
        failed,
        ...reads,
        logout
      ])
    })

    it("renders a passing wait's failed poll neutral and a timed-out wait's red", async () => {
      const failedRead = {
        ...reads[0],
        error: new Error('no such element')
      }
      const failedReadRow = async (parent: CommandLog) => {
        const panel = await mountPanel({
          commands: [failedRead, reads[1], parent, logout],
          mutations: []
        })
        if (!parent.error) {
          toggle(shadowAll(panel, ROWS)[0])
          await settle(panel)
        }
        return shadowAll(panel, ROWS).find(
          (row) => entryOf(row) === failedRead
        )!
      }

      const passing = await failedReadRow({ ...wait, result: true })
      expect(passing.hasAttribute('failed')).toBe(false)
      expect(
        shadow(passing, 'button:not(.toggle)')?.getAttribute('title')
      ).toBe('Retried past by its wait: no such element')

      const timedOut = await failedReadRow({
        ...wait,
        error: new Error('waitUntil timed out')
      })
      expect(timedOut.hasAttribute('failed')).toBe(true)
    })

    it("renders a passing wait's failed poll neutral in the player tree too", async () => {
      const failedRead = { ...reads[0], error: new Error('no such element') }
      const groups: TraceActionChild[] = [
        {
          group: {
            callId: 'test',
            title: 'waits on what the page shows',
            startTime: RUN_START,
            endTime: RUN_START + 600,
            children: [
              {
                commandIndex: 2,
                children: [{ commandIndex: 0 }, { commandIndex: 1 }]
              }
            ]
          }
        }
      ]
      const panel = await mountPanel({
        commands: [failedRead, reads[1], { ...wait, result: true }],
        mutations: [],
        groups
      })
      toggle(shadowAll(panel, COMMAND_ROW)[0])
      await settle(panel)

      const row = shadowAll(panel, COMMAND_ROW).find(
        (r) => entryOf(r) === failedRead
      )!
      expect(row.hasAttribute('failed')).toBe(false)
    })

    it('replays a nested read as it replays a top-level row', async () => {
      const failed = { ...wait, error: new Error('waitUntil timed out') }
      const panel = await mountPanel(liveInputs(failed))
      const shown = new Promise<CommandEventProps>((resolve) => {
        window.addEventListener(
          'show-command',
          (event) => resolve(event.detail),
          { once: true }
        )
      })

      clickRow(shadowAll(panel, ROWS)[2])
      await settle(panel)

      expect((await shown).command).toBe(reads[1])
      expect(shadowAll(panel, ACTIVE_ROW).map(entryOf)).toEqual([reads[1]])
    })

    // Regression: fallback durations came from the visible tree order, where a wait is listed before what it issued.
    it('times a nested row with no start of its own against the next action in time, not the next row shown', async () => {
      const read = commandLog({
        command: 'getText',
        args: ['#flash'],
        id: 21,
        parentId: 20,
        timestamp: RUN_START + 120
      })
      const failed = commandLog({
        command: 'waitUntil',
        args: [],
        id: 20,
        startTime: RUN_START,
        timestamp: RUN_START + 300,
        error: new Error('waitUntil timed out')
      })
      const panel = await mountPanel({
        commands: [read, failed, logout],
        mutations: []
      })

      const rows = shadowAll(panel, ROWS)
      expect(rows.map(entryOf)).toEqual([failed, read, logout])
      expect(durationOf(rows[1])).toBe(180)
    })

    it('nests the reads under the wait in the player tree, collapsed until it is toggled', async () => {
      const commands = [...reads, wait, logout]
      const groups: TraceActionChild[] = [
        {
          group: {
            callId: 'test',
            title: 'waits on what the page shows',
            startTime: RUN_START,
            endTime: RUN_START + 600,
            failed: true,
            children: [
              {
                commandIndex: 2,
                children: [{ commandIndex: 0 }, { commandIndex: 1 }]
              },
              { commandIndex: 3 }
            ]
          }
        }
      ]
      const panel = await mountPanel({ commands, mutations: [], groups })

      expect(shadowAll(panel, COMMAND_ROW).map(entryOf)).toEqual([wait, logout])

      toggle(shadowAll(panel, COMMAND_ROW)[0])
      await settle(panel)

      const rows = shadowAll(panel, COMMAND_ROW)
      expect(rows.map(entryOf)).toEqual([wait, ...reads, logout])
      expect((rows[1] as HTMLElement).style.paddingLeft).toBe('28px')
    })
    // Regression: the chevron was positioned against the row's border box, so an indented row's chevron sat in its parent's column.
    describe('chevron of an indented row', () => {
      const failedWait = (id: number, parentId?: number) =>
        commandLog({
          command: 'waitUntil',
          args: [],
          id,
          parentId,
          startTime: RUN_START + id,
          timestamp: RUN_START + 500 - id,
          error: new Error('waitUntil timed out')
        })
      const nestedWaits = [
        failedWait(30),
        failedWait(31, 30),
        failedWait(32, 31),
        commandLog({
          command: 'getText',
          args: ['#flash'],
          id: 33,
          parentId: 32,
          timestamp: RUN_START + 100
        })
      ]
      const indentOf = (row: Element) =>
        parseFloat((row as HTMLElement).style.paddingLeft || '0')

      /** Each row with a chevron: its indent, and whether the chevron lies inside that indent's content box. */
      const chevrons = (rows: Element[]) =>
        rows
          .filter((row) => shadow(row, 'button.toggle'))
          .map((row) => {
            const left = (selector: string) =>
              shadow(row, selector)!.getBoundingClientRect().left
            return {
              indent: indentOf(row),
              inside:
                left('button.toggle') >=
                row.getBoundingClientRect().left + indentOf(row)
            }
          })

      it('keeps the chevron in its own column at depth 1 and 2 in the live list', async () => {
        const panel = await mountPanel({ commands: nestedWaits, mutations: [] })

        expect(chevrons(shadowAll(panel, ROWS))).toEqual([
          { indent: 0, inside: true },
          { indent: 14, inside: true },
          { indent: 28, inside: true }
        ])
      })

      it('keeps the chevron in its own column at depth 1 and 2 in the player tree', async () => {
        const groups: TraceActionChild[] = [
          {
            group: {
              callId: 'test',
              title: 'waits inside waits',
              startTime: RUN_START,
              endTime: RUN_START + 600,
              failed: true,
              children: [
                {
                  commandIndex: 0,
                  children: [
                    {
                      commandIndex: 1,
                      children: [{ commandIndex: 2 }]
                    }
                  ]
                }
              ]
            }
          }
        ]
        const panel = await mountPanel({
          commands: [nestedWaits[0], nestedWaits[1], nestedWaits[3]],
          mutations: [],
          groups
        })

        expect(chevrons(shadowAll(panel, COMMAND_ROW))).toEqual([
          { indent: 14, inside: true },
          { indent: 28, inside: true }
        ])
      })
    })
  })

  describe('pinned group rows', () => {
    // A test holding a step holding more actions than the box shows.
    const many = Array.from({ length: 30 }, (_, i) =>
      commandLog({ command: `step${i}`, timestamp: RUN_START + i })
    )
    const tree: TraceActionChild[] = [
      {
        group: {
          callId: 'suite',
          title: 'Login',
          startTime: RUN_START,
          endTime: RUN_START + 30,
          children: [
            {
              group: {
                callId: 'test',
                title: 'signs in',
                startTime: RUN_START,
                endTime: RUN_START + 30,
                children: [
                  {
                    group: {
                      callId: 'step',
                      title: 'When I sign in',
                      startTime: RUN_START,
                      endTime: RUN_START + 30,
                      children: many.map((_, commandIndex) => ({
                        commandIndex
                      }))
                    }
                  }
                ]
              }
            }
          ]
        }
      }
    ]
    const nextFrame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

    /** The tree in a box of its own that scrolls, as the workbench tab and the trace list do. */
    async function scrolledTree(props: Partial<DevtoolsActions> = {}) {
      const panel = await mountPanel({
        commands: many,
        mutations: [],
        groups: tree
      })
      Object.assign(panel, props)
      const box = document.createElement('div')
      box.style.cssText = 'height:240px; overflow-y:auto; display:flex'
      panel.before(box)
      box.append(panel)
      await settle(panel)
      box.scrollTop = box.scrollHeight
      await nextFrame()
      await nextFrame()
      await settle(panel)
      return { panel, box }
    }
    const pinnedTitles = (panel: Element) =>
      shadowAll(panel, '.pinned-row .pinned-label').map((label) =>
        label.textContent?.replace(/\s+/g, ' ').trim()
      )

    it('pins no step before the list scrolls', async () => {
      const panel = await mountPanel({ groups: loginActionTree.groups })

      expect(pinnedTitles(panel)).toEqual([])
      expect(
        shadowAll(panel, GROUP_ROW).map((row) => getComputedStyle(row).position)
      ).not.toContain('sticky')
    })

    it('pins the suite, test and step holding the actions in view', async () => {
      const { panel } = await scrolledTree()

      expect(pinnedTitles(panel)).toEqual([
        'Login',
        'signs in',
        'When I sign in'
      ])
    })

    it('pins below a row pinned above the list, folding the outer steps into fewer slots', async () => {
      const { panel } = await scrolledTree({ pinOffset: 44, pinnedRows: 2 })

      expect(pinnedTitles(panel)).toEqual([
        'Login › signs in',
        'When I sign in'
      ])
      expect(shadow<HTMLElement>(panel, '.pin-anchor')?.style.top).toBe('44px')
    })

    it('scrolls back to a step when its pinned row is clicked', async () => {
      const { panel, box } = await scrolledTree()
      const [, test] = shadowAll<HTMLButtonElement>(panel, '.pinned-row')

      test.click()
      await nextFrame()

      const row = shadowAll<GroupRowElement>(panel, GROUP_ROW).find(
        (r) => r.group?.title === 'signs in'
      )!
      expect(row.getBoundingClientRect().top).toBeCloseTo(
        box.getBoundingClientRect().top + 34,
        0
      )
    })
  })
})
