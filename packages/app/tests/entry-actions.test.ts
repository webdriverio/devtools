import { describe, it, expect } from 'vitest'
import { noteWorker, type CommandLog } from '@wdio/devtools-shared'

import {
  actionsByEntry,
  cachedActionsByEntry,
  hasActions,
  splitUnassigned
} from '../src/components/sidebar/entry-actions.js'
import type { TestEntry } from '../src/components/sidebar/types.js'

const cmd = (
  command: string,
  timestamp: number,
  extra: Partial<CommandLog> = {}
): CommandLog => ({ command, args: [], timestamp, ...extra })

const load = (timestamp: number) =>
  ({ type: 'childList', url: '/page', timestamp }) as TraceMutation

const names = (commands: CommandLog[]) => commands.map((c) => c.command)

/** A tree row; `start`/`end` give it a time window, `children` nest under it. */
const row = (
  uid: string,
  children: TestEntry[] = [],
  window: { start?: number; end?: number } = {}
): TestEntry => ({
  uid,
  label: uid,
  type: children.length ? 'suite' : 'test',
  children,
  ...window
})

describe('actionsByEntry', () => {
  const uids = [row('t1', [row('step1')]), row('t2')]

  it("lists a page load under its own worker's test when tests run in parallel", () => {
    const first = cmd('url', 100, { testUid: 't1' })
    const second = cmd('url', 200, { testUid: 't2' })
    const loaded = load(90)
    noteWorker([first], 1)
    noteWorker([second, loaded], 2)
    const { byUid } = actionsByEntry([first, second], [loaded], uids)
    expect(byUid.get('t1')!.mutations).toEqual([])
    expect(byUid.get('t2')!.mutations).toEqual([loaded])
  })

  it("lists each command under its own test's row", () => {
    const { byUid, unassigned } = actionsByEntry(
      [
        cmd('url', 100, { testUid: 't1' }),
        cmd('click', 200, { testUid: 't2' }),
        cmd('getText', 300, { testUid: 't1' })
      ],
      [],
      uids
    )
    expect(names(byUid.get('t1')!.commands)).toEqual(['url', 'getText'])
    expect(names(byUid.get('t2')!.commands)).toEqual(['click'])
    expect(hasActions(unassigned)).toBe(false)
  })

  it('puts a command under its Cucumber step when the tree holds the step', () => {
    const { byUid } = actionsByEntry(
      [
        cmd('click', 100, { testUid: 't1', stepUid: 'step1' }),
        cmd('url', 50, { testUid: 't1', stepUid: 'unknown-step' })
      ],
      [],
      uids
    )
    expect(names(byUid.get('step1')!.commands)).toEqual(['click'])
    expect(names(byUid.get('t1')!.commands)).toEqual(['url'])
  })

  it('keeps the commands of a test the tree does not hold, and untagged ones, apart', () => {
    const { byUid, unassigned } = actionsByEntry(
      [cmd('url', 100), cmd('click', 200, { testUid: 'gone' })],
      [],
      uids
    )
    expect(byUid.size).toBe(0)
    expect(names(unassigned.commands)).toEqual(['url', 'click'])
  })

  it('keeps a nested row with the row that issued it', () => {
    const { byUid } = actionsByEntry(
      [
        cmd('waitUntil', 300, { id: 1, testUid: 't1', stepUid: 'step1' }),
        cmd('getText', 150, { id: 2, parentId: 1, testUid: 't1' })
      ],
      [],
      uids
    )
    expect(names(byUid.get('step1')!.commands)).toEqual([
      'waitUntil',
      'getText'
    ])
    expect(byUid.has('t1')).toBe(false)
  })

  it("never follows a parent id into another test's rows", () => {
    // Parallel workers number their rows separately, so ids repeat across tests.
    const { byUid } = actionsByEntry(
      [
        cmd('waitUntil', 300, { id: 1, testUid: 't1' }),
        cmd('getText', 150, { id: 2, parentId: 1, testUid: 't2' })
      ],
      [],
      uids
    )
    expect(names(byUid.get('t1')!.commands)).toEqual(['waitUntil'])
    expect(names(byUid.get('t2')!.commands)).toEqual(['getText'])
  })

  it('survives a parent chain that loops', () => {
    const { byUid } = actionsByEntry(
      [
        cmd('a', 100, { id: 1, parentId: 2, testUid: 't1' }),
        cmd('b', 200, { id: 2, parentId: 1, testUid: 't2' })
      ],
      [],
      uids
    )
    const listed = [...byUid.values()].flatMap((s) => names(s.commands))
    expect(listed.sort()).toEqual(['a', 'b'])
  })

  it('gives a document load to the command that was running when it happened', () => {
    const early = load(150)
    const late = load(900)
    const { byUid } = actionsByEntry(
      [
        cmd('click', 100, { testUid: 't1' }),
        cmd('url', 200, { testUid: 't2' })
      ],
      [early, late, { type: 'attributes', timestamp: 160 } as TraceMutation],
      uids
    )
    expect(byUid.get('t2')!.mutations).toEqual([early, late])
    expect(byUid.get('t1')!.mutations).toEqual([])
  })

  it('leaves a page that loads after its click with the test that clicked, not with the next one', () => {
    const page = load(150)
    const { byUid } = actionsByEntry(
      [
        cmd('click', 100, { testUid: 't1', startTime: 90 }),
        cmd('url', 300, { testUid: 't2', startTime: 200 })
      ],
      [page],
      uids
    )
    expect(byUid.get('t1')!.mutations).toEqual([page])
  })

  it('leaves document loads unassigned when no command exists', () => {
    const page = load(10)
    const { unassigned } = actionsByEntry([], [page], uids)
    expect(unassigned.mutations).toEqual([page])
  })

  it('times every row against the whole run', () => {
    const first = cmd('url', 100, { testUid: 't1' })
    const second = cmd('click', 250, { testUid: 't2' })
    const page = load(50)
    const { byUid } = actionsByEntry([second, first], [page], uids)
    const scope = byUid.get('t2')!
    expect(scope.gapOf.get(page)).toBe(50)
    expect(scope.gapOf.get(first)).toBe(150)
    // The last row has no next, so it falls back to the gap before it.
    expect(scope.gapOf.get(second)).toBe(150)
  })
})

describe('splitUnassigned', () => {
  const uids = [row('t1')]

  it('lists untagged actions that ran before every test above the tree, and later ones below it', () => {
    const [above, below] = splitUnassigned(
      actionsByEntry(
        [
          cmd('url', 100),
          cmd('click', 200, { testUid: 't1' }),
          cmd('deleteSession', 300)
        ],
        [],
        uids
      )
    )
    expect(names(above.commands)).toEqual(['url'])
    expect(names(below.commands)).toEqual(['deleteSession'])
  })

  it('lists them all above when no test has any action', () => {
    const [above, below] = splitUnassigned(
      actionsByEntry([cmd('url', 100)], [], uids)
    )
    expect(names(above.commands)).toEqual(['url'])
    expect(hasActions(below)).toBe(false)
  })
})

describe('cachedActionsByEntry', () => {
  const commands = [cmd('url', 100, { testUid: 't1' })]
  const tree = {}
  const uids = () => [row('t1')]

  it('hands back the same scopes while the run is unchanged, without reading the tree again', () => {
    const group = cachedActionsByEntry()
    const first = group(commands, undefined, tree, uids)
    let read = false
    const again = group(commands, undefined, tree, () => {
      read = true
      return uids()
    })

    expect(again).toBe(first)
    expect(read).toBe(false)
  })

  it('groups again when the commands, page loads or tree change', () => {
    const group = cachedActionsByEntry()
    const first = group(commands, undefined, tree, uids)

    expect(group([...commands], undefined, tree, uids)).not.toBe(first)
    expect(group(commands, [], tree, uids)).not.toBe(first)
    expect(group(commands, undefined, {}, uids)).not.toBe(first)
  })
})

describe('actionsByEntry when the runner names a test another way than its row', () => {
  // As a WebdriverIO Cucumber run reports it: the tree's scenario and step uids
  // come from the reporter, the commands' from the service, and they differ.
  const tree = [
    row(
      'feature',
      [
        row(
          'scenario-row',
          [
            row('given-row', [], { start: 100, end: 200 }),
            row('when-row', [], { start: 200, end: 400 })
          ],
          { start: 90, end: 400 }
        ),
        row('outline-row', [row('then-row', [], { start: 500, end: 600 })], {
          start: 490,
          end: 600
        })
      ],
      { start: 80, end: 600 }
    )
  ]
  const service = (command: string, startTime: number, step: number) =>
    cmd(command, startTime + 5, {
      startTime,
      testUid: 'stable-scenario',
      stepUid: `stable-scenario:step:${step}`
    })

  it('lists each command under the step that was running when it started', () => {
    const { byUid, unassigned } = actionsByEntry(
      [
        service('url', 120, 1),
        service('setValue', 250, 2),
        service('click', 300, 2),
        service('getText', 550, 3)
      ],
      [],
      tree
    )
    expect(names(byUid.get('given-row')!.commands)).toEqual(['url'])
    expect(names(byUid.get('when-row')!.commands)).toEqual([
      'setValue',
      'click'
    ])
    expect(names(byUid.get('then-row')!.commands)).toEqual(['getText'])
    expect(hasActions(unassigned)).toBe(false)
  })

  it("lists a hook's command, between steps, under the scenario", () => {
    const { byUid } = actionsByEntry(
      [service('reloadSession', 95, 0)],
      [],
      tree
    )
    expect(names(byUid.get('scenario-row')!.commands)).toEqual([
      'reloadSession'
    ])
  })

  it("lists a scenario's hooks around its steps, as they ran", () => {
    const scenario = [
      row(
        'scenario-row',
        [
          row('given-row', [], { start: 100, end: 200 }),
          row('when-row', [], { start: 200, end: 400 })
        ],
        { start: 90, end: 450 }
      )
    ]
    const { byUid, afterChildren } = actionsByEntry(
      [service('deleteCookies', 95, 0), service('reloadSession', 420, 0)],
      [],
      scenario
    )
    expect(names(byUid.get('scenario-row')!.commands)).toEqual([
      'deleteCookies'
    ])
    expect(names(afterChildren.get('scenario-row')!.commands)).toEqual([
      'reloadSession'
    ])
  })

  it('keeps a command that ran outside every row apart', () => {
    const { unassigned } = actionsByEntry([service('url', 10, 1)], [], tree)
    expect(names(unassigned.commands)).toEqual(['url'])
  })

  it("keeps a parallel worker's commands out of the other worker's rows running at the same time", () => {
    const worker = (name: string, from: number, to: number, mid: number) =>
      row(
        `${name}-feature`,
        [
          row(
            `${name}-scenario`,
            [
              row(`${name}-step-1`, [], { start: from, end: mid }),
              row(`${name}-step-2`, [], { start: mid, end: to })
            ],
            { start: from, end: to }
          )
        ],
        { start: from, end: to }
      )
    const parallel = [worker('a', 0, 1000, 500), worker('b', 200, 1200, 700)]
    const a = (command: string, at: number) =>
      cmd(command, at + 5, { startTime: at, testUid: 'svc-a' })

    const { byUid } = actionsByEntry(
      [a('url', 150), a('click', 400), a('setValue', 600), a('getText', 900)],
      [],
      parallel
    )
    expect(names(byUid.get('a-step-1')!.commands)).toEqual(['url', 'click'])
    expect(names(byUid.get('a-step-2')!.commands)).toEqual([
      'setValue',
      'getText'
    ])
    expect([...byUid.keys()].some((uid) => uid.startsWith('b-'))).toBe(false)
  })

  // Regression: a scenario of another worker that spanned all of this one's commands took them.
  it("keeps a worker's commands in its own scenario when another worker's one runs around it", () => {
    const scenario = (name: string, from: number, to: number, of: number) =>
      row(
        `${name}-scenario`,
        [{ ...row(`${name}-step`, [], { start: from, end: to }), worker: of }],
        { start: from, end: to }
      )
    const inner = cmd('click', 400, { testUid: 'svc' })
    const outer = cmd('url', 60, { testUid: 'svc' })
    noteWorker([inner], 1)
    noteWorker([outer], 2)
    const { byUid } = actionsByEntry(
      [outer, inner],
      [],
      [scenario('inner', 40, 500, 1), scenario('outer', 50, 1000, 2)]
    )
    expect(names(byUid.get('inner-step')!.commands)).toEqual(['click'])
    expect(names(byUid.get('outer-step')!.commands)).toEqual(['url'])
  })

  it('places a command by time when its worker reported no test, as after a reconnect', () => {
    const click = cmd('click', 60, { testUid: 'svc' })
    noteWorker([click], 9)
    const step = { ...row('step', [], { start: 0, end: 100 }), worker: 1 }
    const { byUid } = actionsByEntry([click], [], [step])
    expect(names(byUid.get('step')!.commands)).toEqual(['click'])
  })

  it('counts a row still running as open-ended', () => {
    const running = [row('t1', [], { start: 100 })]
    const { byUid } = actionsByEntry([cmd('click', 5000)], [], running)
    expect(names(byUid.get('t1')!.commands)).toEqual(['click'])
  })

  it('stays inside the test a command names when the tree holds it', () => {
    const named = [
      row('t1', [row('s1', [], { start: 100, end: 200 })], {
        start: 100,
        end: 200
      }),
      row('t2', [row('s2', [], { start: 100, end: 200 })], {
        start: 100,
        end: 200
      })
    ]
    const { byUid } = actionsByEntry(
      [cmd('click', 150, { testUid: 't1' })],
      [],
      named
    )
    expect(names(byUid.get('s1')!.commands)).toEqual(['click'])
    expect(byUid.has('s2')).toBe(false)
  })
})
