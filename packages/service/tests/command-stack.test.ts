import { describe, it, expect, beforeEach } from 'vitest'

import { CommandStack } from '../src/command-stack.js'

let stack: CommandStack

const enter = (command: string, args: unknown[] = [], fromUserCode = true) =>
  stack.enter(command, args, 'login.spec.ts:7', fromUserCode, false)
const settle = (command: string, error?: Error) =>
  stack.settle(command, false, error)
const named = (name: string, message: string) =>
  Object.assign(new Error(message), { name })
const stale = named(
  'stale element reference',
  "Cached elements 'By.accessibilityId: Sydney' do not exist in DOM anymore"
)
const missing = named('no such element', 'no such element: ~Allow')

describe('CommandStack: a command WDIO 9 and 10.0 run per attempt', () => {
  beforeEach(() => {
    stack = new CommandStack()
  })

  it('keeps one row open across a stale element that the retry recovered', () => {
    const opened = enter('click')
    expect(enter('click')).toBeUndefined()
    expect(settle('click', stale)).toBeUndefined()
    expect(enter('click', [], false)).toBeUndefined()
    const row = settle('click')
    expect(row?.frame).toBe(opened?.frame)
    expect(settle('click')).toBeUndefined()
  })

  it('settles the row from the wrapper hook when the retry failed too', () => {
    const opened = enter('click')
    enter('click')
    expect(settle('click', stale)).toBeUndefined()
    enter('click')
    expect(settle('click', stale)).toBeUndefined()
    expect(settle('click', stale)?.frame).toBe(opened?.frame)
  })

  it("keeps the spec's arguments, which only an attempt's hook sees", () => {
    enter('setValue')
    enter('setValue', ['Sydney'])
    settle('setValue', stale)
    enter('setValue', ['Sydney'])
    expect(settle('setValue')?.frame.attemptArgs).toEqual(['Sydney'])
  })

  it('closes the row when a passing attempt ends, as before', () => {
    const opened = enter('click')
    enter('click')
    expect(settle('click')?.frame).toBe(opened?.frame)
    expect(settle('click')).toBeUndefined()
  })

  it('closes a failed row at once when WDIO fires one hook pair (10.2)', () => {
    const opened = enter('click')
    expect(settle('click', stale)?.frame).toBe(opened?.frame)
  })

  it('waits for the wrapper after an attempt that WDIO treats as not interactable', () => {
    const opened = enter('click')
    enter('click')
    expect(
      settle(
        'click',
        named('element not interactable', 'element not interactable')
      )
    ).toBeUndefined()
    enter('click')
    expect(settle('click')?.frame).toBe(opened?.frame)
  })

  it('closes the row on an attempt WDIO does not retry, so a skipped wrapper hook strands nothing', () => {
    const opened = enter('click')
    enter('click')
    expect(settle('click', missing)?.frame).toBe(opened?.frame)
    expect(enter('getText')).toBeDefined()
  })

  it('applies the same to a command a wait issued', () => {
    const wait = enter('waitUntil', [null, { timeout: 300 }])
    stack.open(wait!.frame, 1, wait!.frames, [null, { timeout: 300 }])
    const issued = enter('click')
    enter('click')
    expect(settle('click', stale)).toBeUndefined()
    enter('click')
    expect(settle('click')).toEqual({
      frame: issued?.frame,
      nesting: { parentId: 1 }
    })
    expect(settle('waitUntil')?.nesting).toEqual({ id: 1 })
  })
})

describe('CommandStack: a same-named command the service issued', () => {
  beforeEach(() => {
    stack = new CommandStack()
  })

  it("is not counted as an attempt of the spec's command", () => {
    const opened = enter('takeScreenshot')
    expect(
      stack.enter('takeScreenshot', [], undefined, false, true)
    ).toBeUndefined()
    enter('takeScreenshot')
    expect(settle('takeScreenshot', stale)).toBeUndefined()
    enter('takeScreenshot')
    expect(settle('takeScreenshot')?.frame).toBe(opened?.frame)
  })
})
