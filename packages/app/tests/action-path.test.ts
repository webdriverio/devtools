import { describe, it, expect } from 'vitest'
import type { CommandLog, TraceActionChild } from '@wdio/devtools-shared'

import { actionPath } from '../src/components/workbench/action-path.js'
import type { SuiteStatsFragment } from '../src/controller/types.js'

const cmd = (extra: Partial<CommandLog> = {}): CommandLog => ({
  command: 'click',
  args: [],
  timestamp: 1,
  ...extra
})

const labels = (parts: { label: string }[]) => parts.map((p) => p.label)

describe('actionPath', () => {
  const scenario: SuiteStatsFragment = {
    uid: 'scenario',
    title: 'Sign in',
    parent: 'Login',
    tests: [{ uid: 'step', title: 'When I submit' }]
  }
  const feature: SuiteStatsFragment = {
    uid: 'feature',
    title: 'Login',
    file: '/repo/features/login.feature',
    suites: [scenario],
    tests: [{ uid: 'test', title: 'signs in' }]
  }
  // Registered flat, as the backend sends it: the nested suite is its own entry.
  const suites = [{ feature, scenario }]

  it('names the spec file, the suites and the test a live command ran in', () => {
    const parts = actionPath(cmd({ testUid: 'test' }), { suites })

    expect(labels(parts)).toEqual([
      'login.feature',
      'Login',
      'signs in',
      'click'
    ])
    expect(parts[0].code).toBe(true)
    expect(parts[parts.length - 1].code).toBe(true)
  })

  it('names the step when the run reports it, as the tree nests it', () => {
    const parts = actionPath(cmd({ testUid: 'scenario', stepUid: 'step' }), {
      suites
    })

    expect(labels(parts)).toEqual([
      'login.feature',
      'Login',
      'Sign in',
      'When I submit',
      'click'
    ])
  })

  it("prefers the command's own title", () => {
    expect(
      labels(actionPath(cmd({ title: 'Expect.toHaveText' }), { suites }))
    ).toEqual(['Expect.toHaveText'])
  })

  it('names only the command when nothing places it', () => {
    expect(labels(actionPath(cmd({ testUid: 'gone' }), { suites }))).toEqual([
      'click'
    ])
  })

  it("names a trace command's groups, outermost first", () => {
    const commands = [cmd({ command: 'url' }), cmd({ command: 'click' })]
    const groups: TraceActionChild[] = [
      {
        group: {
          callId: 'suite',
          title: 'Login',
          startTime: 0,
          endTime: 1,
          children: [
            { commandIndex: 0 },
            {
              group: {
                callId: 'test',
                title: 'signs in',
                startTime: 0,
                endTime: 1,
                children: [{ commandIndex: 1 }]
              }
            }
          ]
        }
      }
    ]

    expect(labels(actionPath(commands[1], { groups, commands }))).toEqual([
      'Login',
      'signs in',
      'click'
    ])
    expect(labels(actionPath(commands[0], { groups, commands }))).toEqual([
      'Login',
      'url'
    ])
  })

  it('places a command the runner names another way by when it ran, as the tree does', () => {
    const step = {
      uid: 'given-row',
      title: 'Given I open the page',
      start: '1970-01-01T00:00:00.100Z',
      end: '1970-01-01T00:00:00.200Z'
    }
    const scenarioRow: SuiteStatsFragment = {
      uid: 'scenario-row',
      title: 'Opens the page',
      parent: 'Feature',
      start: new Date(90),
      end: new Date(300),
      tests: [step as never]
    }
    const root: SuiteStatsFragment = {
      uid: 'feature-row',
      title: 'Feature',
      file: '/repo/packages/adapter',
      featureFile: '/repo/features/open.feature',
      start: new Date(80),
      end: new Date(300),
      suites: [scenarioRow],
      tests: []
    }
    const url = cmd({
      command: 'url',
      startTime: 120,
      timestamp: 150,
      testUid: 'stable-scenario',
      stepUid: 'stable-scenario:step:1'
    })

    expect(
      labels(
        actionPath(url, { suites: [{ root, scenarioRow }], commands: [url] })
      )
    ).toEqual([
      'open.feature',
      'Feature',
      'Opens the page',
      'Given I open the page',
      'url'
    ])
  })

  it("names a file once when its suite already carries the file's name", () => {
    const module: SuiteStatsFragment = {
      uid: 'module',
      title: 'test_login.py',
      file: '/repo/test_login.py',
      tests: [{ uid: 't', title: 'test_logs_in' }]
    }
    expect(
      labels(actionPath(cmd({ testUid: 't' }), { suites: [{ module }] }))
    ).toEqual(['test_login.py', 'test_logs_in', 'click'])
  })
})
