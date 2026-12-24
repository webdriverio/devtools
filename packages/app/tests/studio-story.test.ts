import { describe, expect, it } from 'vitest'
import type { CommandLog, TraceActionChild } from '@wdio/devtools-shared'

import { firstStepOf } from '../src/components/studio/launch.js'
import {
  liveSources,
  traceSources
} from '../src/components/studio/story-source.js'
import {
  buildStory,
  firstFailure,
  type Lane
} from '../src/components/studio/story.js'
import type { SuiteStatsFragment } from '../src/controller/types.js'

const row = (
  command: string,
  startTime: number,
  more: Partial<CommandLog> = {}
): CommandLog => ({
  command,
  args: [],
  startTime,
  timestamp: startTime + 50,
  ...more
})

const login = [
  row('url', 0, { timestamp: 400 }),
  row('setValue', 450),
  row('click', 520)
]

const oneLane = (commands: CommandLog[]) =>
  buildStory(traceSources(undefined, commands), commands).lanes[0]

describe('buildStory', () => {
  it('gives a skipped test a time only when it ran something', () => {
    const lane = (commands: CommandLog[]) =>
      buildStory(
        [
          {
            uid: 't',
            title: 't',
            path: [],
            state: 'skipped',
            start: 0,
            end: 3000,
            commands
          }
        ],
        commands
      ).lanes[0]
    expect(lane([])?.duration).toBeUndefined()
    expect(lane(login)?.duration).toBe(3000)
  })

  it('counts a command a wait issued under its wait', () => {
    const lane = oneLane([
      row('waitUntil', 0, { id: 1 }),
      row('getText', 10, { id: 2, parentId: 1 })
    ])
    expect(lane.steps).toHaveLength(1)
  })

  it('tells the steps in the order they began, and finds the one that failed', () => {
    const failing = row('click', 100, {
      error: { name: 'Error', message: 'no such element' }
    })
    const commands = [failing, row('url', 0)]
    const story = buildStory(traceSources(undefined, commands), commands)
    expect(
      story.steps.map(({ index, command, failed }) => [
        index,
        command.command,
        failed
      ])
    ).toEqual([
      [0, 'url', false],
      [1, 'click', true]
    ])
    expect(firstFailure(story)?.command).toBe(failing)
  })
})

const suite = (more: Partial<SuiteStatsFragment>): SuiteStatsFragment =>
  ({ uid: 's', title: 'Login', tests: [], suites: [], ...more }) as never

describe('liveSources', () => {
  const entry = (uid: string, title: string, start: number, state = 'passed') =>
    ({
      uid,
      title,
      state,
      start: new Date(start),
      end: new Date(start + 1000)
    }) as never

  it('gives each test a lane, and a hook one of its own', () => {
    const suites = [
      {
        s: suite({
          start: new Date(0) as never,
          tests: [entry('a', 'logs in', 1000), entry('b', 'logs out', 3000)]
        })
      }
    ]
    const lanes = liveSources(suites, [
      row('url', 100, { testUid: 's' }),
      row('click', 1100, { testUid: 'a' })
    ])
    expect(
      lanes.map(({ title, commands }) => [title, commands.length])
    ).toEqual([
      ['Before Login', 1],
      ['logs in', 1],
      ['logs out', 0]
    ])
  })

  it('stands what ran outside a test where it ran, above the tests or below them', () => {
    const suites = [{ s: suite({ tests: [entry('a', 'logs in', 1000)] }) }]
    const lanes = liveSources(suites, [
      row('url', 10),
      row('click', 1100, { testUid: 'a' }),
      row('deleteSession', 5000)
    ])
    expect(lanes.map(({ title }) => title)).toEqual([
      'Before the tests',
      'logs in',
      'After the tests'
    ])
  })

  // Regression: rerunning one test emptied every other test's row.
  describe('while one test runs again', () => {
    const [passed, failed] = [
      entry('a', 'logs in', 1000),
      entry('b', 'logs out', 3000, 'failed')
    ]
    const commands = [
      row('url', 1100, { testUid: 'a', id: 1 }),
      row('click', 3100, {
        testUid: 'b',
        id: 2,
        error: { name: 'Error', message: 'gone' }
      })
    ]
    const told = (tests: unknown[], ran: CommandLog[], before?: Lane[]) =>
      buildStory(
        liveSources([{ s: suite({ tests: tests as never }) }], ran),
        ran,
        before
      )
    const first = told([passed, failed], commands)

    it('keeps the steps of the others, and says they are of the run before', () => {
      const again = told(
        [entry('a', 'logs in', 9000, 'running'), failed],
        [],
        first.lanes
      )
      expect(
        again.lanes.map(({ steps, earlier }) => [steps.length, earlier])
      ).toEqual([
        [0, undefined],
        [1, true]
      ])
      expect(again.steps.map(({ index }) => index)).toEqual([0])
      // The first story's steps keep the places it gave them.
      expect(first.steps.map(({ index }) => index)).toEqual([0, 1])
    })

    it('tells its own failure before one that was left from the run before', () => {
      const again = told([passed, failed], commands.slice(0, 1), first.lanes)
      expect(firstFailure(again, true)).toBeUndefined()
      expect(firstFailure(again)?.command).toBe(commands[1])
    })
  })

  it('finds where a test, or the suite around it, is looked at first', () => {
    const suites = [
      {
        s: suite({
          tests: [
            entry('a', 'logs in', 1000),
            entry('b', 'logs out', 3000, 'failed')
          ]
        })
      }
    ]
    const commands = [
      row('url', 1100, { testUid: 'a', id: 1 }),
      row('click', 1200, { testUid: 'a', id: 2 }),
      row('url', 3100, { testUid: 'b', id: 3 }),
      row('click', 3200, {
        testUid: 'b',
        id: 4,
        error: { name: 'Error', message: 'gone' }
      })
    ]
    const story = buildStory(liveSources(suites, commands), commands)
    const at = (uid: string) => firstStepOf(story, suites, uid)?.index
    expect([at('a'), at('b'), at('s'), at('nowhere')]).toEqual([
      0,
      3,
      3,
      undefined
    ])
  })

  it('keeps a scenario one test, with the actions of all its steps', () => {
    const suites = [
      {
        s: suite({
          title: 'Logging in',
          tests: [
            entry('g', 'Given I am on the login page', 0),
            entry('t', 'Then I see a message', 2000)
          ]
        })
      }
    ]
    const commands = [
      row('url', 10, { testUid: 'g' }),
      row('getText', 2100, { testUid: 't' })
    ]
    const sources = liveSources(suites, commands)
    expect(sources.map(({ title }) => title)).toEqual(['Logging in'])
    expect(sources[0].commands).toEqual(commands)
  })

  // Regression: a step in another language made each step a test of its own, and a picked step was not found.
  it.each([
    { from: 'its type', scenario: { type: 'scenario' } },
    { from: 'its file', scenario: { file: '/features/connexion.feature' } }
  ])(
    'knows a scenario by $from in any language, and finds a step picked in it',
    ({ scenario }) => {
      const steps = suite({
        ...(scenario as object),
        uid: 'scenario',
        title: 'Se connecter',
        parent: 's',
        tests: [
          entry('g', 'Soit la page de connexion', 0),
          entry('t', 'Alors un message apparait', 2000)
        ]
      })
      const suites = [{ s: suite({ title: 'Connexion', suites: [steps] }) }]
      const commands = [
        row('url', 10, { testUid: 'scenario' }),
        row('getText', 2100, { testUid: 'scenario' })
      ]
      const sources = liveSources(suites, commands)
      expect(sources.map(({ title }) => title)).toEqual(['Se connecter'])
      const story = buildStory(sources, commands)
      expect(firstStepOf(story, suites, 't')?.command.command).toBe('getText')
    }
  )
})

describe('traceSources', () => {
  const group = (title: string, children: TraceActionChild[], failed = false) =>
    ({
      group: {
        callId: title,
        title,
        startTime: 0,
        endTime: 1,
        failed,
        children
      }
    }) as TraceActionChild

  it('gives each test of a nested suite its lane, under the suites it is in', () => {
    const lanes = traceSources(
      [
        group('Login', [
          group('works', [{ commandIndex: 0 }]),
          group('fails', [{ commandIndex: 1 }], true)
        ])
      ],
      [row('url', 0), row('click', 100)]
    )
    expect(lanes.map(({ title, path, state }) => [title, path, state])).toEqual(
      [
        ['works', ['Login'], 'passed'],
        ['fails', ['Login'], 'failed']
      ]
    )
  })
})

describe('traceSources, a test that did nothing', () => {
  it('is not called passed', () => {
    const group = { callId: 'g', title: 'idle', startTime: 0, endTime: 1 }
    const [lane] = traceSources(
      [{ group: { ...group, children: [] } } as TraceActionChild],
      []
    )
    expect(lane.state).toBe('unknown')
  })
})
