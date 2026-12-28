import { describe, it, expect } from 'vitest'

import {
  liveCommandsFor,
  liveWindowFor
} from '../src/components/workbench/compare/stepResolution.js'

describe('liveWindowFor', () => {
  it('spans the earliest step start to the latest step end', () => {
    expect(
      liveWindowFor([
        { uid: 'a', start: 200, end: 300 },
        { uid: 'b', start: 100, end: 250 }
      ])
    ).toEqual({ start: 100, end: 300 })
  })

  it('ends a running step now', () => {
    expect(liveWindowFor([{ uid: 'a', start: 100 }], 900)).toEqual({
      start: 100,
      end: 900
    })
  })

  it('is undefined when no step reports a bound', () => {
    expect(liveWindowFor([{ uid: 'a' }])).toBeUndefined()
    expect(liveWindowFor([])).toBeUndefined()
  })

  it('ignores an unbounded step rather than widening the window', () => {
    expect(
      liveWindowFor([{ uid: 'a', start: 100, end: 200 }, { uid: 'b' }], 900)
    ).toEqual({ start: 100, end: 200 })
  })

  it('keeps filtering by the end when no step reports a start', () => {
    expect(liveWindowFor([{ uid: 'a', end: 400 }])).toEqual({
      start: 0,
      end: 400
    })
  })
})

// Regression: a rerun's own window left out a check recorded just after its test ended, and took in what other workers ran meanwhile.
describe('liveCommandsFor', () => {
  const test = (uid: string, start: number, end?: number) => ({
    uid,
    title: uid,
    start: new Date(start),
    end: end === undefined ? undefined : new Date(end)
  })
  const suite = (uid: string, ...tests: ReturnType<typeof test>[]) => ({
    [uid]: { uid, title: uid, start: new Date(100), tests, suites: [] }
  })
  const suites = [
    suite('login', test('logs in', 100, 200), test('fails', 300, 400)),
    suite('dropdown', test('picks', 110, 390))
  ] as never
  const command = (name: string, timestamp: number, testUid?: string) =>
    ({ command: name, args: [], timestamp, testUid }) as never
  const commands = [
    command('old', 50, 'fails'),
    command('l1', 150, 'logs in'),
    command('d1', 310, 'picks'),
    command('f1', 320, 'fails'),
    command('assert.ok', 401, 'fails')
  ]
  const namesFor = (uid: string) =>
    liveCommandsFor(uid, commands, suites).map((c) => c.command)

  it("keeps a test's own commands of its latest run, by the row the tree lists them under", () => {
    expect(namesFor('fails')).toEqual(['f1', 'assert.ok'])
    expect(namesFor('picks')).toEqual(['d1'])
    expect(namesFor('login')).toEqual(['l1', 'f1', 'assert.ok'])
  })

  it('places by the time window what the tree cannot, as when no start was reported', () => {
    const unstarted = [
      { s: { uid: 's', tests: [{ uid: 't', end: new Date(200) }], suites: [] } }
    ] as never
    const rows = [command('in', 150), command('after', 250)]
    expect(liveCommandsFor('t', rows, unstarted)).toEqual([rows[0]])
  })

  it('keeps every command when the tree does not hold the test', () => {
    expect(namesFor('gone')).toHaveLength(commands.length)
    expect(liveCommandsFor('fails', commands, undefined)).toHaveLength(5)
  })
})
