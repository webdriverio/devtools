// The browsers of a run whose suites run beside each other: which there are, how each is doing, and which is in front.

import { workerOf, type CommandLog } from '@wdio/devtools-shared'

import { runProgress } from '../sidebar/entry-meta.js'
import { isPytestModule, suitesOf } from '../sidebar/run-all.js'
import type { TestEntry } from '../sidebar/types.js'
import { fileBasename } from '../workbench/call-source.js'
import type { Lane } from './story.js'

/** One suite's browser. */
export interface BrowserWindow {
  key: string
  suite: string
  state: 'running' | 'passed' | 'failed'
  /** The test it is at. */
  lane: Lane
  /** The tests it ran, and that one. */
  lanes: readonly Lane[]
  /** The part of its tests that finished, 0 to 1. */
  progress?: number
}

/** How long an ended browser stays: one that passed as a bar, either in front before the next takes its place. */
const STAYS_MS = { passed: 1000, failed: 1500 }
/** How long after the run the browsers stay up before they fold into one. */
const FOLDS_MS = 1400

/** The lane of a suite's hooks is named after the suite. */
const HOOK = /:(Before|After)$/

const isGoing = ({ state }: { state?: string }): boolean =>
  state === 'running' || state === 'pending'

const isRunning = ({ state }: { state?: string }): boolean =>
  state === 'running'

interface Suite {
  entry: TestEntry
  name: string
  running: boolean
  /** Its tests by the browser they ran in: all in one, but where workers share them out. */
  browsers: { lanes: Lane[]; newest?: Lane }[]
  /** Started or listed, but with nothing done yet. */
  waiting: Lane[]
}

/** The suites that can run beside each other, by each test and suite in them. */
function suitesByUid(roots: readonly TestEntry[]): Map<string, Suite> {
  const byUid = new Map<string, Suite>()
  for (const root of roots) {
    const entries = suitesOf(root)
    for (const entry of entries) {
      // Here the root stands for its own tests only.
      const beside = entries.length > 1 && entry === root
      const suite: Suite = {
        entry,
        // pytest names a module by its path.
        name: isPytestModule(root) ? fileBasename(entry.label) : entry.label,
        running: beside
          ? root.children.some((own) => own.type === 'test' && isGoing(own))
          : entry.state === 'running',
        browsers: [],
        waiting: []
      }
      const add = ({ uid, children }: TestEntry): void => {
        if (!byUid.has(uid)) {
          byUid.set(uid, suite)
        }
        children.forEach(add)
      }
      add(entry)
    }
  }
  return byUid
}

const firstOf = ({ steps: [{ command }] }: Lane): number =>
  command.startTime ?? command.timestamp
const lastOf = ({ steps }: Lane): CommandLog => steps[steps.length - 1].command
/** A test can wait a while after its last step, and fail only then. */
const endOf = (lane: Lane): number =>
  Math.max(
    lastOf(lane).timestamp,
    (lane.start ?? firstOf(lane)) + (lane.duration ?? 0)
  )

/** Whether another worker was still at `lane` when `next` began. A suite's own worker can also change, when it connects again. */
function overlaps(lane: Lane, next: Lane): boolean {
  return (
    workerOf(lastOf(lane)) !== workerOf(lastOf(next)) &&
    (isRunning(lane) || endOf(lane) > firstOf(next))
  )
}

function placeIn({ browsers }: Suite, lane: Lane): void {
  // Hooks run between the tests, in whichever browser that is.
  let browser = lane.listed
    ? browsers.find(({ newest }) => !newest || !overlaps(newest, lane))
    : browsers[0]
  if (!browser) {
    browser = { lanes: [] }
    browsers.push(browser)
  }
  browser.lanes.push(lane)
  if (lane.listed) {
    browser.newest = lane
  }
}

function windowsIn({
  entry,
  name,
  running,
  browsers,
  waiting
}: Suite): BrowserWindow[] {
  const busy = browsers.some(({ lanes }) => lanes.some(isRunning))
  return browsers.map(({ lanes }, at) => {
    const now = lanes.find(isRunning)
    // Between two tests the suite goes on in one of them.
    const between = !busy && running && at === 0
    const failed = lanes.find(({ state }) => state === 'failed')
    const broken = !browsers[1] && entry.state === 'failed'
    const newest = lanes.reduce((a, b) => (firstOf(b) >= firstOf(a) ? b : a))
    return {
      key: `${entry.uid}#${at}`,
      suite: name,
      state:
        now || between ? 'running' : failed || broken ? 'failed' : 'passed',
      lane: now ?? (between ? waiting[0] : failed) ?? newest,
      lanes,
      progress: runProgress(entry)
    }
  })
}

/** The browsers that have done something in this run. */
export function windowsOf(
  lanes: readonly Lane[],
  roots: readonly TestEntry[]
): BrowserWindow[] {
  const byUid = suitesByUid(roots)
  const inOrder = lanes
    .filter(({ earlier, steps }) => !earlier && steps.length)
    .sort((a, b) => firstOf(a) - firstOf(b))
  for (const lane of inOrder) {
    const suite = byUid.get(lane.uid.replace(HOOK, ''))
    if (suite) {
      placeIn(suite, lane)
    }
  }
  for (const lane of lanes) {
    if (!lane.steps.length && isGoing(lane)) {
      byUid.get(lane.uid)?.waiting.push(lane)
    }
  }
  return [...new Set(byUid.values())].flatMap(windowsIn)
}

/** The browsers in the order they lie: the one in front, then those behind it. */
export class WindowStack {
  /** Those on show, the front one first; none in a run that has only one at a time. */
  windows: readonly BrowserWindow[] = []
  /** Someone brought the front one there, so it stays until another is picked. */
  pinned = false
  /** The most there were in this run, whose room is kept: the page would change its size with every suite. */
  most = 0

  #all = new Map<string, BrowserWindow>()
  #order: string[] = []
  #endedAt = new Map<string, number>()
  #beside = false
  #overAt?: number

  /** The one in front, also once the others have folded away. */
  get front(): BrowserWindow | undefined {
    return this.#beside ? this.#all.get(this.#order[0]) : undefined
  }

  /** A run starts. */
  reset(): void {
    this.windows = []
    this.pinned = false
    this.most = 0
    this.#all = new Map()
    this.#order = []
    this.#endedAt.clear()
    this.#beside = false
    this.#overAt = undefined
  }

  /** Takes in how the browsers are doing now. */
  update(
    windows: readonly BrowserWindow[],
    running: boolean,
    now = Date.now()
  ): void {
    this.#all = new Map(windows.map((window) => [window.key, window]))
    this.#order = this.#order.filter((key) => this.#all.has(key))
    for (const { key, state } of windows) {
      if (!this.#order.includes(key)) {
        this.#order.push(key)
      }
      if (state === 'running') {
        this.#endedAt.delete(key)
      } else if (!this.#endedAt.has(key)) {
        this.#endedAt.set(key, now)
      }
    }
    this.#overAt = running ? undefined : (this.#overAt ?? now)
    // A finished run that is opened later never had them side by side.
    this.#beside ||=
      running && windows.filter(({ state }) => state === 'running').length > 1
    this.arrange(now)
  }

  /** Moves on what waited for its time. Answers when to ask again. */
  arrange(now = Date.now()): number | undefined {
    if (!this.#beside || this.#past(this.#overAt, FOLDS_MS, now)) {
      this.windows = []
      this.most = 0
      return undefined
    }
    this.#nextToFront(now)
    this.windows = this.#order
      .filter((key, at) => at === 0 || this.#stays(key, now))
      .map((key) => this.#all.get(key)!)
    this.most = Math.max(this.most, this.windows.length)
    const dues = [
      ...(this.#overAt === undefined ? [] : [this.#overAt + FOLDS_MS]),
      ...[...this.#endedAt.values()].flatMap((at) =>
        Object.values(STAYS_MS).map((stays) => at + stays)
      )
    ].filter((at) => at > now)
    return dues.length ? Math.min(...dues) - now : undefined
  }

  /** Brings the browser of this test to the front; one that was `picked` stays there. */
  show(laneUid: string, picked: boolean): void {
    const at = this.#order.findIndex((key) => {
      const { lane, lanes } = this.#all.get(key)!
      return [lane, ...lanes].some(({ uid }) => uid === laneUid)
    })
    if (at > 0) {
      this.#bringForward(this.#order[at])
      this.pinned = false
    }
    this.pinned ||= picked && at >= 0
  }

  #bringForward(key: string): void {
    this.#order = [key, ...this.#order.filter((other) => other !== key)]
  }

  /** What waits its turn comes forward once the browser in front has been over for a moment. */
  #nextToFront(now: number): void {
    const front = this.#all.get(this.#order[0])
    if (!front || this.pinned || front.state === 'running') {
      return
    }
    const next = this.#order.find((key) => isRunning(this.#all.get(key)!))
    if (
      next &&
      this.#past(this.#endedAt.get(front.key), STAYS_MS[front.state], now)
    ) {
      this.#bringForward(next)
    }
  }

  /** One that passed leaves; one that failed stays to be opened. */
  #stays(key: string, now: number): boolean {
    return (
      this.#all.get(key)?.state !== 'passed' ||
      !this.#past(this.#endedAt.get(key), STAYS_MS.passed, now)
    )
  }

  #past = (from: number | undefined, wait: number, now: number): boolean =>
    from !== undefined && now >= from + wait
}
