// A run as the tests it has, each with the steps it took, in the order they are told.

import {
  effectiveFailure,
  nestCommands,
  retriedRows,
  type CommandLog
} from '@wdio/devtools-shared'

export interface StoryStep {
  /** The same step across live updates, which replace its row. */
  key: string
  /** Its place in the whole run, which playback and the bar count by. */
  index: number
  /** Its test's place in the run. */
  lane: number
  command: CommandLog
  failed: boolean
}

/** One test of the run, or what ran outside of any. */
export interface Lane {
  uid: string
  title: string
  /** Its file and suites, outermost first. */
  path: string[]
  state: 'passed' | 'failed' | 'running' | 'skipped' | 'pending' | 'unknown'
  start?: number
  duration?: number
  steps: StoryStep[]
  /** A test of a live run, which the test tree lists too. */
  listed?: true
  /** Its steps are of the run before: this one ran only other tests. */
  earlier?: boolean
}

export interface Story {
  lanes: Lane[]
  steps: StoryStep[]
}

export type LaneSource = Omit<Lane, 'steps' | 'duration'> & {
  commands: CommandLog[]
  end?: number
}

export const stepKey = (command: CommandLog): string =>
  command.callId ??
  (command.id === undefined
    ? `${command.testUid}@${command.timestamp}`
    : `${command.testUid}#${command.id}`)

const startOf = ({ startTime, timestamp }: CommandLog): number =>
  startTime ?? timestamp

const ENDED: Lane['state'][] = ['passed', 'failed', 'skipped']

export function buildStory(
  sources: readonly LaneSource[],
  commands: readonly CommandLog[],
  /** The run as it was last told, whose steps a test that is not run again keeps. */
  before: readonly Lane[] = []
): Story {
  const retried = retriedRows(commands)
  const earlier = new Map(before.map(({ uid, steps }) => [uid, steps]))
  const story: Story = { lanes: [], steps: [] }
  for (const { commands: own, end, ...source } of sources) {
    const kept =
      own.length || !ENDED.includes(source.state)
        ? undefined
        : earlier.get(source.uid)
    const told =
      kept ??
      nestCommands(own)
        .map(({ command }) => command)
        .sort((a, b) => startOf(a) - startOf(b))
        .map((command) => ({
          key: stepKey(command),
          command,
          failed: Boolean(effectiveFailure(command, retried))
        }))
    const steps = told.map((step, at) => ({
      ...step,
      index: story.steps.length + at,
      lane: story.lanes.length
    }))
    story.steps.push(...steps)
    story.lanes.push({
      ...source,
      ...(kept?.length ? { earlier: true } : {}),
      steps,
      duration: spanOf(source, steps, end)
    })
  }
  return story
}

function spanOf(
  { start, state }: Pick<Lane, 'start' | 'state'>,
  steps: readonly StoryStep[],
  end: number | undefined
): number | undefined {
  // An adapter can stamp a skipped test with the time the run took to reach it.
  if (state === 'skipped' && !steps.length) {
    return undefined
  }
  const from = start ?? (steps[0] && startOf(steps[0].command))
  const to = end ?? steps[steps.length - 1]?.command.timestamp
  return from === undefined || to === undefined
    ? undefined
    : Math.max(0, to - from)
}

/** The first failed step, or the last step of the first failed test when no action of it failed; of this run's own tests, else of those it left alone. */
export function firstFailure(
  { lanes }: Story,
  ownOnly = false
): StoryStep | undefined {
  const own = failedIn(lanes.filter(({ earlier }) => !earlier))
  return own ?? (ownOnly ? undefined : failedIn(lanes))
}

function failedIn(lanes: readonly Lane[]): StoryStep | undefined {
  for (const { steps } of lanes) {
    const failed = steps.find((step) => step.failed)
    if (failed) {
      return failed
    }
  }
  const lane = lanes.find(
    ({ state, steps }) => state === 'failed' && steps.length
  )
  return lane && newestOf(lane)
}

export const newestOf = ({ steps }: Lane): StoryStep | undefined =>
  steps[steps.length - 1]

/** The last step of the test the step at `from` is in. */
export function lastStepOfTest(
  { lanes, steps }: Story,
  from: number | undefined
): StoryStep | undefined {
  return from === undefined ? undefined : newestOf(lanes[steps[from].lane])
}

/** The newest step of the run, staying with the test of the step at `from` until that test ends: parallel tests take turns by the millisecond. */
export function latestStep(
  { lanes, steps }: Story,
  from: number | undefined
): StoryStep | undefined {
  const watched = from === undefined ? undefined : lanes[steps[from]?.lane]
  if (watched?.state === 'running') {
    return newestOf(watched)
  }
  let newest: StoryStep | undefined
  for (const lane of lanes) {
    const step = newestOf(lane)
    if (
      step &&
      lane.state === 'running' &&
      (!newest || startOf(step.command) > startOf(newest.command))
    ) {
      newest = step
    }
  }
  return newest
}
