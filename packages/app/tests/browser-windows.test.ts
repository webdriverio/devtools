import { noteWorker, type CommandLog } from '@wdio/devtools-shared'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  windowsOf,
  WindowStack,
  type BrowserWindow
} from '../src/components/studio/browser-windows.js'
import type { Lane } from '../src/components/studio/story.js'
import type { TestEntry } from '../src/components/sidebar/types.js'

type State = 'passed' | 'failed' | 'running' | 'pending'

const test = (uid: string, state: State = 'running'): TestEntry => ({
  uid,
  label: uid,
  type: 'test',
  state,
  children: [],
  specFile: '/repo/shop/test_shop.py'
})
const suite = (
  uid: string,
  state: State,
  children: TestEntry[],
  more: Partial<TestEntry> = {}
): TestEntry => ({ ...test(uid, state), type: 'suite', children, ...more })

/** A test that acted at these times, in a worker of its own when one is given. */
function lane(
  uid: string,
  state: State,
  times: number[] = [],
  worker?: number,
  more: Partial<Lane> = {}
): Lane {
  const commands = times.map(
    (timestamp) => ({ command: 'click', args: [], timestamp }) as CommandLog
  )
  noteWorker(commands, worker)
  return {
    uid,
    title: uid,
    path: [],
    state,
    listed: true,
    steps: commands.map((command, index) => ({
      key: `${uid}${index}`,
      index,
      lane: 0,
      command,
      failed: false
    })),
    ...more
  }
}
const seen = (windows: readonly BrowserWindow[]) =>
  windows.map(({ suite: name, lane: { uid }, state }) => [name, uid, state])

describe('windowsOf', () => {
  it('gives each suite that did something one browser, at the test it runs', () => {
    const roots = [
      suite('Cart', 'running', [test('adds', 'passed'), test('pays')]),
      suite('Menu', 'failed', [
        test('opens', 'failed'),
        test('shuts', 'passed')
      ]),
      suite('Later', 'running', [])
    ]
    const lanes = [
      lane('adds', 'passed', [1, 2], 1),
      lane('pays', 'running', [3], 1),
      lane('opens', 'failed', [1], 2),
      lane('shuts', 'passed', [4], 2)
    ]
    expect(seen(windowsOf(lanes, roots))).toEqual([
      ['Cart', 'pays', 'running'],
      ['Menu', 'opens', 'failed']
    ])
  })

  it('stays one browser between two tests, and when its worker connects again', () => {
    const roots = [
      suite('Cart', 'running', [test('adds', 'passed'), test('pays', 'passed')])
    ]
    const lanes = [
      lane('Cart:Before', 'passed', [0, 5], 1, { listed: undefined }),
      lane('adds', 'passed', [1, 2], 1),
      lane('pays', 'passed', [3, 4], 7)
    ]
    expect(seen(windowsOf(lanes, roots))).toEqual([['Cart', 'pays', 'running']])

    roots[0].children.push(test('leaves'))
    lanes.push(lane('leaves', 'running'))
    expect(seen(windowsOf(lanes, roots))).toEqual([
      ['Cart', 'leaves', 'running']
    ])
  })

  it('stays one browser when a step is told after the next test began', () => {
    const roots = [
      suite('Cart', 'running', [test('adds', 'failed'), test('pays')])
    ]
    const lanes = [
      lane('adds', 'failed', [1, 5], 1),
      lane('pays', 'running', [4], 1)
    ]
    expect(windowsOf(lanes, roots)).toHaveLength(1)
  })

  it('shows two browsers while workers share the tests of one suite', () => {
    const roots = [suite('Cart', 'running', [test('adds'), test('pays')])]
    const lanes = [
      lane('adds', 'running', [1], 1),
      lane('pays', 'running', [2], 2)
    ]
    expect(windowsOf(lanes, roots).map(({ key }) => key)).toEqual([
      'Cart#0',
      'Cart#1'
    ])
  })

  it('keeps two browsers when one failed a while after its last step', () => {
    const roots = [
      suite('Cart', 'running', [test('adds', 'failed'), test('pays')])
    ]
    const lanes = [
      lane('adds', 'failed', [10], 1, { start: 5, duration: 25 }),
      lane('pays', 'running', [20], 2)
    ]
    expect(windowsOf(lanes, roots)).toHaveLength(2)
  })

  it("tells a pytest module's classes from its own tests", () => {
    const own = test('test_a', 'passed')
    const roots = [
      suite('shop/test_shop.py', 'running', [
        own,
        suite('TestCart', 'running', [test('adds')])
      ])
    ]
    const lanes = [
      lane('test_a', 'passed', [1], 1),
      lane('adds', 'running', [1], 2)
    ]
    expect(seen(windowsOf(lanes, roots))).toEqual([
      ['TestCart', 'adds', 'running'],
      ['test_shop.py', 'test_a', 'passed']
    ])
  })

  it('leaves out what an earlier run did', () => {
    const roots = [suite('Cart', 'passed', [test('adds', 'passed')])]
    const lanes = [lane('adds', 'passed', [1], 1, { earlier: true })]
    expect(windowsOf(lanes, roots)).toEqual([])
  })
})

describe('WindowStack', () => {
  let stack: WindowStack
  let states: Record<string, BrowserWindow['state']>
  const tell = (now: number, running = true) =>
    stack.update(
      Object.entries(states).map(([key, state]) => {
        const own = lane(`${key} test`, 'running')
        return { key, suite: key, state, lane: own, lanes: [own] }
      }),
      running,
      now
    )
  const shown = () => stack.windows.map(({ key }) => key).join(' ')

  beforeEach(() => {
    stack = new WindowStack()
    states = { a: 'running', b: 'running', c: 'running' }
    tell(0)
  })

  it('shows none for a run with one browser at a time, or one that is over', () => {
    for (const running of [true, false]) {
      stack.reset()
      states = { a: 'failed', b: running ? 'running' : 'passed' }
      tell(0, running)
      expect(shown()).toBe('')
    }
  })

  it('lets one that passed leave, and has the next join at the back', () => {
    states = { a: 'running', b: 'passed', c: 'running', d: 'running' }
    tell(100)
    expect(shown()).toBe('a b c d')
    expect(stack.arrange(1099)).toBe(1)
    stack.arrange(1100)
    expect(shown()).toBe('a c d')
    expect(stack.most).toBe(4)
  })

  it('keeps one that failed behind, and never brings it forward by itself', () => {
    states.b = 'failed'
    tell(100)
    stack.arrange(60_000)
    expect(shown()).toBe('a b c')
  })

  it('brings a running one forward a moment after the front one ends', () => {
    states = { a: 'failed', b: 'failed', c: 'running' }
    tell(100)
    stack.arrange(1599)
    expect(shown()).toBe('a b c')
    stack.arrange(1600)
    expect(shown()).toBe('c a b')
  })

  it('leaves a picked one in front, even once it is over', () => {
    stack.show('b test', true)
    stack.arrange(0)
    expect(shown()).toBe('b a c')
    states.b = 'passed'
    tell(100)
    stack.arrange(60_000)
    expect(shown()).toBe('b a c')
  })

  it('folds into one a moment after the run', () => {
    states = { a: 'passed', b: 'failed', c: 'passed' }
    tell(100, false)
    expect(shown()).toBe('a b c')
    stack.arrange(1499)
    expect(shown()).toBe('a b')
    expect(stack.arrange(1500)).toBeUndefined()
    expect(shown()).toBe('')
    expect(stack.front?.key).toBe('a')
  })
})
