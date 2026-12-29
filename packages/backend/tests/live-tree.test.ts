import { afterEach, describe, expect, it } from 'vitest'
import { noteWorker, type CommandLog } from '@wdio/devtools-shared'
import {
  actionResolver,
  LOOKUP_ACTION
} from '@wdio/devtools-trace/ending-lookups'
import { rowlessFailures } from '@wdio/devtools-trace/group-failures'

import { baselineStore } from '../src/baselineStore.js'
import { freshRun } from '../src/baseline/utils.js'
import type { ActiveRun, TimeWindowNode } from '../src/baseline/types.js'
import { liveRunStatus, testRun } from '../src/live-run.js'
import { namedForRows, rowNodes } from '../src/live-tree.js'
import { testMetadataFromNodes } from '../src/trace-export.js'

const T0 = 1_800_000_000_000

/** A scenario of two steps. Its rows name it by `testUid`, as an adapter does: Nightwatch by the tree's uid, WebdriverIO by one of its own. */
function cucumberRun(testUid: string, stepUids: string[] = []): ActiveRun {
  const node = (
    uid: string,
    kind: 'suite' | 'test',
    [start, end]: [number, number],
    childUids: string[] = []
  ): [string, TimeWindowNode] => [
    uid,
    { uid, kind, title: `${uid} title`, start, end, childUids }
  ]
  const row = (command: string, at: number, step: number): CommandLog => ({
    command,
    args: [],
    startTime: T0 + at,
    timestamp: T0 + at + 5,
    testUid,
    ...(stepUids[step] ? { stepUid: stepUids[step] } : {})
  })
  return {
    ...freshRun(),
    nodes: new Map([
      node('feature', 'suite', [T0, T0 + 100], ['scenario']),
      node('scenario', 'suite', [T0, T0 + 100], ['given', 'then']),
      node('given', 'test', [T0, T0 + 50]),
      node('then', 'test', [T0 + 51, T0 + 100])
    ]),
    commands: [
      row('url', 1, 0),
      row('click', 30, 0),
      {
        ...row('getText', 60, 1),
        error: { name: 'Error', message: 'no such element' }
      }
    ]
  }
}

const commandsOf = (run: ActiveRun | undefined) =>
  run?.commands.map(({ command }) => command)

// Regression: Cucumber rows name the scenario and the tree lists steps, so a step opened empty and a scenario not at all.
describe.each([
  ["the tree's own id", 'scenario', []],
  ['an id of its own', 'x', ['x:step:1', 'x:step:2']]
])('a live Cucumber run whose rows name the scenario by %s', (_, id, steps) => {
  const run = cucumberRun(id, steps)

  it('opens a step with the rows that ran in it', () => {
    expect(commandsOf(testRun(run, 'given'))).toEqual(['url', 'click'])
    expect(commandsOf(testRun(run, 'then'))).toEqual(['getText'])
  })

  it('opens a scenario and its feature whole, named by their titles', () => {
    for (const uid of ['scenario', 'feature']) {
      const opened = testRun(run, uid)!
      expect(commandsOf(opened)).toEqual(['url', 'click', 'getText'])
      const titles = testMetadataFromNodes(opened.nodes)
      expect(titles.get(id)?.title).toBe('scenario title')
      if (steps.length) {
        expect(titles.get('x:step:2')?.title).toBe('then title')
      }
    }
  })

  it("names a failed step's error from its row", () => {
    const failed = cucumberRun(id, steps)
    failed.nodes.get('then')!.state = 'failed'
    const [first] = liveRunStatus(failed, () => false, false).tests
    expect(first).toMatchObject({ uid: 'then', error: 'no such element' })
  })

  it('lists a failed step once in the trace of the whole run', () => {
    const failed = cucumberRun(id, steps)
    failed.nodes.get('then')!.state = 'failed'
    const nodes = namedForRows(failed, rowNodes(failed))
    expect(
      rowlessFailures(failed.commands, testMetadataFromNodes(nodes))
    ).toEqual([])
  })

  // Regression: the scenario had no state of its own, so the lookup its step failed on was taken for plumbing and left out.
  it('keeps the lookup a step failed on', () => {
    const failed = cucumberRun(id, steps)
    const lookup = failed.commands[2]!
    lookup.command = 'findElement'
    const step = failed.nodes.get('then')!
    step.state = 'failed'
    step.error = lookup.error
    for (const { commands, nodes } of [
      { ...failed, nodes: namedForRows(failed, rowNodes(failed)) },
      testRun(failed, 'then')!,
      testRun(failed, 'scenario')!
    ]) {
      const actionOf = actionResolver(commands, testMetadataFromNodes(nodes))
      expect(actionOf(lookup)).toEqual(LOOKUP_ACTION)
    }
  })

  // Regression: a passed step opened as a failed trace, with the error of a step after it.
  it("leaves another step's failure out of a passed step", () => {
    const failed = cucumberRun(id, steps)
    const outcome = { state: 'failed', error: { message: 'no such element' } }
    failed.nodes.get('given')!.state = 'passed'
    Object.assign(failed.nodes.get('then')!, outcome)
    for (const scenario of [{}, outcome]) {
      Object.assign(failed.nodes.get('scenario')!, scenario)
      const { commands, nodes } = testRun(failed, 'given')!
      const tests = testMetadataFromNodes(nodes)
      expect(rowlessFailures(commands, tests)).toEqual([])
      expect(tests.get(id)?.state).toBe('passed')
    }
  })

  it('waits for a scenario that is still running', () => {
    const running = cucumberRun(id, steps)
    running.nodes.get('then')!.state = 'running'
    expect(testRun(running, 'scenario')).toBeUndefined()
  })
})

describe('a step listed before its turn', () => {
  afterEach(() => baselineStore.resetActiveRun())

  it('starts when it runs, not when its scenario was listed', () => {
    const report = (step: object) =>
      baselineStore.recordEvent('suites', [
        { s: { uid: 's', type: 'suite', start: T0, tests: [step], suites: [] } }
      ])
    const step = { uid: 'step', type: 'test', title: 'step' }
    report({ ...step, state: 'pending', start: T0 })
    report({ ...step, state: 'running', start: T0 + 40 })
    report({ ...step, state: 'passed', start: T0 + 40, end: T0 + 60 })
    expect(baselineStore.activeRun().nodes.get('step')).toMatchObject({
      start: T0 + 40,
      end: T0 + 60
    })
  })
})

// Regression: the scenario of another worker that ran around this one took its commands.
it("opens a scenario with its own worker's rows when another worker's runs around it", () => {
  const inner = cucumberRun('x')
  const outer = cucumberRun('x')
  const rename = (uid: string) => `outer ${uid}`
  const around = [...outer.nodes.values()].map((node) => ({
    ...node,
    uid: rename(node.uid),
    start: T0 - 10,
    end: T0 + 500,
    childUids: node.childUids.map(rename)
  }))
  noteWorker([...inner.nodes.values()], 1)
  noteWorker(inner.commands, 1)
  noteWorker(around, 2)
  const run = {
    ...inner,
    nodes: new Map([
      ...inner.nodes,
      ...around.map((node) => [node.uid, node] as const)
    ])
  }
  expect(commandsOf(testRun(run, 'then'))).toEqual(['getText'])
  expect(commandsOf(testRun(run, 'outer then'))).not.toContain('getText')
})
