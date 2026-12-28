// Which tests a run has and which actions are each one's, from a live run's suites or a trace's step tree.

import {
  isGherkinStep,
  retriedRows,
  stepOutcome,
  type CommandLog,
  type TraceActionChild,
  type TraceActionGroupNode
} from '@wdio/devtools-shared'

import type { SuiteStatsFragment } from '../../controller/types.js'
import { actionsByEntry, splitUnassigned } from '../sidebar/entry-actions.js'
import { getTestEntry } from '../sidebar/test-entry-state.js'
import type { TestEntry } from '../sidebar/types.js'
import type { LaneSource } from './story.js'

const allGherkin = (titles: string[]) =>
  titles.length > 0 && titles.every(isGherkinStep)

type Suites = readonly Record<string, SuiteStatsFragment>[]

/** The root suites as the tree draws them, each once. */
export function rootEntries(suites: Suites | undefined): TestEntry[] {
  const roots = new Map(
    (suites ?? [])
      .flatMap((map) => Object.values(map))
      .filter((suite) => !suite.parent)
      .map((suite) => [suite.uid, suite])
  )
  return [...roots.values()].map((suite) => getTestEntry(suite, () => true))
}

/** A Cucumber scenario is one test, whatever its steps are reported as and whatever language they are in. */
function isScenario(
  { children, suiteType, featureFile, specFile }: TestEntry,
  nested: boolean
): boolean {
  if (!children.length || children.some(({ type }) => type !== 'test')) {
    return false
  }
  const inFeature = (featureFile ?? specFile)?.endsWith('.feature')
  return (
    suiteType === 'scenario' ||
    Boolean(nested && inFeature) ||
    allGherkin(children.map(({ label }) => label))
  )
}

const laneState = (state: string | undefined): LaneSource['state'] =>
  (state as LaneSource['state']) ?? 'unknown'

export function liveSources(
  suites: Suites | undefined,
  commands: readonly CommandLog[]
): LaneSource[] {
  const entries = rootEntries(suites)
  const actions = actionsByEntry(commands, [], entries)
  const { byUid, afterChildren } = actions
  const lanes: LaneSource[] = []
  const actionsOf = (uid: string) => [
    ...(byUid.get(uid)?.commands ?? []),
    ...(afterChildren.get(uid)?.commands ?? [])
  ]
  const lane = (entry: TestEntry, path: string[]): LaneSource => ({
    uid: entry.uid,
    title: entry.label,
    path,
    state: laneState(entry.state),
    start: entry.start,
    end: entry.end,
    listed: true,
    commands: actionsOf(entry.uid)
  })
  const walk = (entry: TestEntry, path: string[]) => {
    if (entry.type === 'test') {
      lanes.push(lane(entry, path))
      return
    }
    const { children } = entry
    if (isScenario(entry, path.length > 0)) {
      const commands = children.flatMap(({ uid }) => actionsOf(uid))
      const own = lane(entry, path)
      lanes.push({ ...own, commands: [...own.commands, ...commands] })
      return
    }
    lanes.push(...hookLane(entry, path, 'Before', byUid))
    children.forEach((child) => walk(child, [...path, entry.label]))
    lanes.push(...hookLane(entry, path, 'After', afterChildren))
  }
  entries.forEach((entry) => walk(entry, []))
  const [first, last] = splitUnassigned(actions)
  return withStray(lanes, first.commands, last.commands)
}

/** A hook's actions run beside the suite's tests, not in one. */
function hookLane(
  { uid, label }: TestEntry,
  path: string[],
  when: 'Before' | 'After',
  scopes: ReadonlyMap<string, { commands: CommandLog[] }>
): LaneSource[] {
  const commands = scopes.get(uid)?.commands ?? []
  return commands.length
    ? [
        {
          uid: `${uid}:${when}`,
          title: `${when} ${label}`,
          path,
          state: 'unknown',
          commands
        }
      ]
    : []
}

/** Actions of no test stand where they ran: a session's set-up above the tests, what follows them below. */
function withStray(
  lanes: LaneSource[],
  first: CommandLog[],
  last: CommandLog[] = []
): LaneSource[] {
  const stray = (uid: string, title: string, commands: CommandLog[]) =>
    commands.length
      ? [{ uid, title, path: [], state: 'unknown' as const, commands }]
      : []
  return [
    ...stray('outside', lanes.length ? 'Before the tests' : 'This run', first),
    ...lanes,
    ...stray('outside-after', 'After the tests', last)
  ]
}

const groupsIn = (children: readonly TraceActionChild[]) =>
  children.flatMap((child) => ('group' in child ? [child.group] : []))

/** A runner that records one test a trace puts its hooks and steps at the top, with no group for the test itself. */
const HOOKS_AT_THE_TOP = 'Before Hooks'

function onlyTest(
  groups: readonly TraceActionGroupNode[],
  commands: readonly CommandLog[]
): LaneSource {
  return {
    uid: 'only-test',
    title: 'This test',
    path: [],
    state: groups.some(({ failed }) => failed) ? 'failed' : 'passed',
    start: groups[0].startTime,
    end: Math.max(...groups.map(({ endTime }) => endTime)),
    commands: [...commands]
  }
}

export function traceSources(
  groups: readonly TraceActionChild[] | undefined,
  commands: readonly CommandLog[]
): LaneSource[] {
  if (!groups) {
    return withStray([], [...commands])
  }
  const top = groupsIn(groups)
  if (top.some(({ title }) => title === HOOKS_AT_THE_TOP)) {
    return [onlyTest(top, commands)]
  }
  const retried = retriedRows(commands)
  const lanes: LaneSource[] = []
  const own = (children: readonly TraceActionChild[]) =>
    children.flatMap((child) =>
      'group' in child ? [] : (commands[child.commandIndex] ?? [])
    )
  const walk = (group: TraceActionGroupNode, path: string[]) => {
    const inner = groupsIn(group.children)
    const steps = allGherkin(inner.map(({ title }) => title))
    const held = own(group.children)
    if (steps) {
      held.push(...inner.flatMap((step) => allCommands(step, commands)))
    }
    if (held.length || !inner.length) {
      lanes.push({
        uid: group.callId,
        title: group.title,
        path,
        state: stepOutcome(group, commands, retried),
        start: group.startTime,
        end: group.endTime,
        commands: held
      })
    }
    if (!steps) {
      inner.forEach((child) => walk(child, [...path, group.title]))
    }
  }
  top.forEach((group) => walk(group, []))
  const stray = own(groups)
  const start = Math.min(
    ...lanes.flatMap((lane) => lane.commands.map(({ timestamp }) => timestamp))
  )
  const before = ({ timestamp }: CommandLog) => timestamp <= start
  return withStray(
    lanes,
    stray.filter(before),
    stray.filter((command) => !before(command))
  )
}

/** Every action under a step, those of the groups inside it included. */
const allCommands = (
  group: TraceActionGroupNode,
  commands: readonly CommandLog[]
): CommandLog[] =>
  group.children.flatMap((child) =>
    'group' in child
      ? allCommands(child.group, commands)
      : (commands[child.commandIndex] ?? [])
  )
