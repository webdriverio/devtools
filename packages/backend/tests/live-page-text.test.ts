import {
  noteWorker,
  type CommandLog,
  type TraceMutation
} from '@wdio/devtools-shared'
import { ReplayedPage } from '@wdio/devtools-trace/replayed-page'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ActiveRun } from '../src/baseline/types.js'
import { freshRun } from '../src/baseline/utils.js'
import { withPageTexts } from '../src/live-page-text.js'

const row = (
  command: string,
  startTime: number,
  extra: Partial<CommandLog> = {}
): CommandLog => ({
  command,
  args: [],
  startTime,
  timestamp: startTime + 5,
  ...extra
})

/** A page load whose body holds one heading. */
const page = (heading: string, timestamp: number): TraceMutation => ({
  type: 'childList',
  removedNodes: [],
  addedNodes: [
    {
      type: 'html',
      props: {
        children: {
          type: 'body',
          props: { children: { type: 'h1', props: { children: heading } } }
        }
      }
    }
  ],
  timestamp,
  url: `https://shop.test/${heading}`
})

const run = (part: Partial<ActiveRun>): ActiveRun => ({
  ...freshRun(),
  ...part
})

const headings = ({ actionSnapshots }: Readonly<ActiveRun>) =>
  actionSnapshots.map(
    ({ command, snapshotText }) =>
      `${command}: ${/heading\[1\] "(\w+)"/.exec(snapshotText ?? '')?.[1]}`
  )

describe('withPageTexts', () => {
  afterEach(() => vi.restoreAllMocks())

  it('measures the pages of a long run only until that is too much work itself', async () => {
    const counted = vi
      .spyOn(ReplayedPage.prototype, 'countElements')
      .mockReturnValue(1_000_000)
    const commands = Array.from({ length: 9 }, (_, i) => row('click', i * 100))
    const mutations = commands.map((_, i) => page(`P${i}`, i * 100 + 50))
    const long = run({ commands, mutations })
    const { actionSnapshots } = await withPageTexts(long, long, 'every row')
    expect(counted).toHaveBeenCalledTimes(2)
    expect(actionSnapshots.at(-1)?.snapshotText).toContain('P8')
  })

  const login = row('url', 100)
  const click = row('click', 200, { screenshot: 'SHOT' })
  const check = row('getText', 300, { error: { name: 'E', message: 'no' } })
  const whole = run({
    commands: [login, click, check],
    mutations: [page('Login', 110), page('Secure', 250)]
  })

  it('gives each row the page it left behind, a click the one it led to', async () => {
    const { actionSnapshots } = await withPageTexts(whole, whole, 'every row')
    expect(headings(run({ actionSnapshots }))).toEqual([
      'url: Login',
      'click: Secure',
      'getText: Secure'
    ])
    expect(actionSnapshots[1]).toMatchObject({
      timestamp: 205,
      screenshot: 'SHOT'
    })
  })

  it('starts from the page an earlier test opened', async () => {
    const test = run({ commands: [check], mutations: [] })
    expect(headings(await withPageTexts(test, whole, 'every row'))).toEqual([
      'getText: Secure'
    ])
  })

  // Regression: a later test's page changes were shown as the page of an earlier test's last action.
  it('stops at the end of the test, when a later one changes the page without a command', async () => {
    const last = { ...check, testUid: 't' }
    const node = { uid: 't', kind: 'test' as const, childUids: [], end: 310 }
    const later = {
      ...whole,
      commands: [login, click, last],
      mutations: [...whole.mutations, page('Later', 900)]
    }
    const test = run({ commands: [last], nodes: new Map([['t', node]]) })
    expect(headings(await withPageTexts(test, later, 'every row'))).toEqual([
      'getText: Secure'
    ])
  })

  it('reads the pages of the failures only when asked for those', async () => {
    expect(headings(await withPageTexts(whole, whole, 'failures'))).toEqual([
      'url: undefined',
      'click: undefined',
      'getText: Secure'
    ])
  })

  it('reads the page of a lookup the run failed on, as the trace shows it', async () => {
    const lookup = row('findElement', 300, {
      error: { name: 'Error', message: 'no such element' }
    })
    const failed = run({
      commands: [row('url', 100), row('findElement', 200), lookup],
      mutations: [page('Login', 101)]
    })
    expect(headings(await withPageTexts(failed, failed, 'failures'))).toEqual([
      'url: undefined',
      'findElement: Login'
    ])
  })

  // Regression: a command that arrived during a pause went into the trace without its picture.
  it('leaves out what arrives while it reads the pages', async () => {
    const going = run({
      commands: [row('url', 100)],
      mutations: [page('Login', 101)]
    })
    const pending = withPageTexts(going, going, 'every row')
    going.commands.push(row('click', 200))
    going.mutations.push(page('Cart', 203))
    const read = await pending
    expect(read.commands.map(({ command }) => command)).toEqual(['url'])
    expect(read.mutations).toHaveLength(1)
    expect(headings(read)).toEqual(['url: Login'])
  })

  it('leaves a run alone that sent its own snapshots or no page', async () => {
    const own = run({
      ...whole,
      actionSnapshots: [{ timestamp: 1, command: 'url' }]
    })
    expect(await withPageTexts(own, own, 'every row')).toBe(own)
    const native = run({ commands: [click] })
    expect(await withPageTexts(native, native, 'every row')).toBe(native)
  })

  it("keeps parallel workers' pages apart", async () => {
    const mine = [row('url', 100), page('Mine', 101)] as const
    const other = [row('url', 100), page('Other', 102)] as const
    noteWorker(mine, 1)
    noteWorker(other, 2)
    const both = run({
      commands: [mine[0], other[0]],
      mutations: [mine[1], other[1]]
    })
    expect(headings(await withPageTexts(both, both, 'every row'))).toEqual([
      'url: Mine',
      'url: Other'
    ])
  })

  // Regression: a wait was given the page its own first poll found, not the one it failed on.
  it('gives a failed wait the page it ended on', async () => {
    const wait = row('expect.toHaveText', 100, {
      timestamp: 5100,
      id: 1,
      error: { name: 'E', message: 'no' }
    })
    const poll = row('getText', 110, { id: 2, parentId: 1 })
    const waited = run({
      commands: [wait, poll, row('click', 6000)],
      mutations: [
        page('Loading', 50),
        page('Broken', 2000),
        page('Later', 6010)
      ]
    })
    expect(headings(await withPageTexts(waited, waited, 'failures'))[0]).toBe(
      'expect.toHaveText: Broken'
    )
  })

  // Regression: one text per row held the backend for minutes on a large page.
  it('reads a large page at the failure and near the end only', async () => {
    const large = (at: number): TraceMutation => ({
      ...page('Large', at),
      addedNodes: [
        {
          type: 'html',
          props: {
            children: {
              type: 'body',
              props: {
                children: Array.from({ length: 9000 }, () => ({
                  type: 'p',
                  props: { children: `v${at}` }
                }))
              }
            }
          }
        }
      ]
    })
    const starts = Array.from({ length: 40 }, (_, at) => at * 10)
    const long = run({
      commands: starts.map((at) =>
        row(
          'click',
          at,
          at === 100 ? { error: { name: 'E', message: 'no' } } : {}
        )
      ),
      mutations: starts.map((at) => large(at + 1))
    })
    const { actionSnapshots } = await withPageTexts(long, long, 'every row')
    expect(
      actionSnapshots.flatMap(({ snapshotText }, at) =>
        snapshotText ? [at] : []
      )
    ).toEqual([10, ...Array.from({ length: 21 }, (_, at) => at + 19)])
  })
})
