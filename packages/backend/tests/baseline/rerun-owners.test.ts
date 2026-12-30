import { describe, expect, it } from 'vitest'
import { WS_SCOPE } from '@wdio/devtools-shared'

import { RerunOwners } from '../../src/baseline/rerun-owners.js'
import type { TimeWindowNode } from '../../src/baseline/types.js'

const NODES = new Map<string, TimeWindowNode>([
  ['file', { uid: 'file', kind: 'suite', childUids: ['login', 'other'] }],
  ['login', { uid: 'login', kind: 'suite', childUids: ['a'] }],
  ['a', { uid: 'a', kind: 'test', childUids: [] }],
  ['other', { uid: 'other', kind: 'test', childUids: [] }]
])
const SUITES = [
  {
    file: {
      uid: 'file',
      tests: [{ uid: 'other' }],
      suites: [{ uid: 'login', tests: [{ uid: 'a' }] }]
    }
  }
]
const COMMANDS = [{ testUid: 'a' }, { testUid: 'other' }, { command: 'url' }]

describe('RerunOwners', () => {
  it('leaves every report as it is until a rerun starts', () => {
    const owners = new RerunOwners()
    expect(owners.own('suites', SUITES, 0)).toBe(SUITES)
    expect(owners.own('commands', COMMANDS, 0)).toBe(COMMANDS)
  })

  it('takes a suite and its tests from the workers before the rerun, and from no others', () => {
    const owners = new RerunOwners()
    const rerun = owners.start(['login'], NODES)

    expect(owners.own('suites', SUITES, 0)).toEqual([
      { file: { uid: 'file', tests: [{ uid: 'other' }], suites: [] } }
    ])
    expect(owners.own('commands', COMMANDS, 0)).toEqual(COMMANDS.slice(1))
    expect(owners.own('suites', SUITES, rerun)).toBe(SUITES)
  })

  it('answers nothing for a message that is all taken over', () => {
    const owners = new RerunOwners()
    owners.start(['file'], NODES)

    expect(owners.own('suites', SUITES, 0)).toBeUndefined()
    expect(owners.own('commands', [{ testUid: 'a' }], 0)).toBeUndefined()
    for (const [scope, data] of [
      [WS_SCOPE.replaceCommand, { command: { testUid: 'a' } }],
      [WS_SCOPE.clearCommands, { testUid: 'a' }],
      [WS_SCOPE.clearExecutionData, { uid: 'login' }]
    ] as const) {
      expect(owners.own(scope, data, 0)).toBeUndefined()
    }
    expect(owners.own('consoleLogs', [1], 0)).toEqual([1])
  })

  it('lets a later rerun take a test from an earlier one', () => {
    const owners = new RerunOwners()
    const first = owners.start(['a'], NODES)
    owners.start(['other'], NODES)
    expect(owners.own('commands', COMMANDS, first)).toEqual([
      COMMANDS[0],
      COMMANDS[2]
    ])
  })

  it('takes a test the older worker is first to name inside a taken suite', () => {
    const owners = new RerunOwners()
    owners.start(['login'], NODES)
    owners.own(
      'suites',
      [{ login: { uid: 'login', tests: [{ uid: 'new' }] } }],
      0
    )
    expect(owners.own('commands', [{ testUid: 'new' }], 0)).toBeUndefined()
  })

  it('gives the tests of a rerun that could not start back, and only those', () => {
    const owners = new RerunOwners()
    owners.start(['other'], NODES)
    owners.start(['a'], NODES)
    owners.release()
    expect(owners.own('commands', COMMANDS, 0)).toEqual([
      COMMANDS[0],
      COMMANDS[2]
    ])
  })

  it('gives them back to the rerun that had them, not to the first run', () => {
    const owners = new RerunOwners()
    const first = owners.start(['a'], NODES)
    owners.start(['a'], NODES)
    owners.release()
    expect(owners.own('commands', [{ testUid: 'a' }], 0)).toBeUndefined()
    expect(owners.own('commands', [{ testUid: 'a' }], first)).toHaveLength(1)
  })

  it('hands several entries to one rerun', () => {
    const owners = new RerunOwners()
    const rerun = owners.start(['a', 'other'], NODES)
    for (const testUid of ['a', 'other']) {
      expect(owners.own('commands', [{ testUid }], 0)).toBeUndefined()
      expect(owners.own('commands', [{ testUid }], rerun)).toHaveLength(1)
    }
  })

  it('takes every test when all are rerun, until a run of its own starts', () => {
    const owners = new RerunOwners()
    owners.start(undefined, NODES)
    expect(owners.own('suites', SUITES, 0)).toBeUndefined()

    owners.clear()
    expect(owners.own('suites', SUITES, 0)).toEqual(SUITES)
  })
})
