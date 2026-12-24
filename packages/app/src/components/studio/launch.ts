import type { Metadata, RunnerRequestBody } from '@wdio/devtools-shared'

import type { SuiteStatsFragment } from '../../controller/types.js'
import { actionsByEntry } from '../sidebar/entry-actions.js'
import { findEntry, runDetailOf, runRequestOf } from '../sidebar/run-detail.js'
import { isRunDisabledDetail } from '../sidebar/runnerCapabilities.js'
import type { TestEntry, TestRunDetail } from '../sidebar/types.js'
import { rootEntries } from './story-source.js'
import type { Story, StoryStep } from './story.js'

type Suites = Record<string, SuiteStatsFragment>[] | undefined

export type LaunchEvent = 'app-test-run' | 'app-test-preserve-rerun'

const detailIn = (entries: TestEntry[], uid: string) => {
  const entry = findEntry(entries, uid)
  return entry && runDetailOf(entry)
}

const detailOf = (suites: Suites, uid: string) =>
  detailIn(rootEntries(suites), uid)

export function canLaunch(
  metadata: Metadata | undefined,
  suites: Suites,
  uid: string
): boolean {
  const detail = detailOf(suites, uid)
  return Boolean(detail && !isRunDisabledDetail(metadata, detail))
}

/** The steps of a test, a suite or a Cucumber step. */
export function stepsOf(
  { lanes, steps }: Story,
  suites: Suites,
  uid: string
): StoryStep[] {
  const roots = rootEntries(suites)
  const entry = findEntry(roots, uid)
  const inside = entry ? uidsIn(entry) : [uid]
  if (lanes.some((lane) => inside.includes(lane.uid))) {
    return steps.filter(({ lane }) => inside.includes(lanes[lane].uid))
  }
  // A Cucumber step has no lane of its own; its actions stand in its scenario's.
  const { byUid } = actionsByEntry(
    steps.map(({ command }) => command),
    [],
    roots
  )
  const own = new Set(inside.flatMap((at) => byUid.get(at)?.commands ?? []))
  return steps.filter(
    ({ command }) => own.has(command) || inside.includes(command.testUid ?? '')
  )
}

/** Where one is looked at first: what failed in it, else its start. */
export function firstStepOf(
  story: Story,
  suites: Suites,
  uid: string
): StoryStep | undefined {
  const steps = stepsOf(story, suites, uid)
  return steps.find(({ failed }) => failed) ?? steps[0]
}

const uidsIn = ({ uid, children }: TestEntry): string[] => [
  uid,
  ...children.flatMap(uidsIn)
]

/** Hands a test to the test tree in `root`, which launches it as its own row would. */
export function launchTest(
  root: ParentNode,
  suites: Suites,
  uid: string,
  type: LaunchEvent
): boolean {
  const detail = detailOf(suites, uid)
  return Boolean(detail && tellTree(root, type, detail))
}

/** What runs these tests, of those that can be launched. */
export function requestsFor(
  metadata: Metadata | undefined,
  suites: Suites,
  uids: readonly string[]
): RunnerRequestBody[] {
  const entries = uids.length ? rootEntries(suites) : []
  return uids.flatMap((uid) => {
    const detail = detailIn(entries, uid)
    return detail && !isRunDisabledDetail(metadata, detail)
      ? [runRequestOf(metadata, detail)]
      : []
  })
}

export const stopRun = (root: ParentNode): boolean =>
  tellTree(root, 'app-test-stop')

const tellTree = (root: ParentNode, type: string, detail?: TestRunDetail) =>
  Boolean(
    root
      .querySelector('wdio-devtools-sidebar')
      ?.shadowRoot?.querySelector('wdio-devtools-sidebar-explorer')
      ?.dispatchEvent(new CustomEvent(type, { detail }))
  )
