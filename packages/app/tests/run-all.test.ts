import type { Metadata } from '@wdio/devtools-shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runAllRequest } from '../src/components/sidebar/run-all.js'
import type { TestEntry } from '../src/components/sidebar/types.js'

const suite = (
  label: string,
  children: TestEntry[] = [],
  extra: Partial<TestEntry> = {}
): TestEntry => ({
  uid: label,
  label,
  fullTitle: label,
  type: 'suite',
  children,
  specFile: '/specs/shop.ts',
  ...extra
})
const test = (label: string): TestEntry => ({
  ...suite(label),
  type: 'test'
})
const metadata = (extra: object = {}, options: object = {}) =>
  ({ options: { framework: 'mocha', ...options }, ...extra }) as Metadata
const uids = (groups?: { uid: string }[][]) =>
  groups?.map((group) => group.map(({ uid }) => uid))

let stored: string | null = null
beforeEach(() => {
  stored = null
  vi.stubGlobal('localStorage', { getItem: () => stored })
})
afterEach(() => vi.unstubAllGlobals())

describe('runAllRequest', () => {
  const roots = [
    suite('Cart', [suite('totals', [test('adds')])]),
    suite('Menu', [test('opens')])
  ]

  it('names every root suite with its file, and how many run at once', () => {
    const body = runAllRequest(metadata({}, { launchCommand: 'mocha' }), roots)
    expect(body).toMatchObject({ uid: '*', runAll: true, parallel: 3 })
    expect(uids(body.groups)).toEqual([['Cart'], ['Menu']])
    expect(body.groups?.[0][0]).toMatchObject({
      specFile: '/specs/shop.ts',
      fullTitle: 'Cart'
    })
    // A command can name every file, so one in each group would outgrow the server's limit.
    expect(JSON.stringify(body.groups)).not.toContain('Command')
  })

  it('splits a pytest module by its classes, its own tests staying together', () => {
    const specFile = '/repo/test_shop.py'
    const cart = suite('TestCart', [test('adds')], { specFile })
    const module = (...children: TestEntry[]) =>
      suite('test_shop.py', children, { specFile })
    const nested = 'shop/test_shop.py'
    const groupsOf = (root: TestEntry) =>
      uids(runAllRequest(metadata(), [root]).groups)

    expect(groupsOf(module(cart))).toEqual([['TestCart']])
    expect(groupsOf(module(test('test_a'), cart))).toEqual([
      ['TestCart'],
      ['test_shop.py']
    ])
    for (const file of [
      '/repo/shop/test_shop.py',
      'C:\\repo\\shop\\test_shop.py'
    ]) {
      const root = suite(nested, [test('test_a'), cart], { specFile: file })
      expect(groupsOf(root)).toEqual([['TestCart'], [nested]])
    }
  })

  it('names none with the switch off: they run one after the other', () => {
    stored = 'false'
    const body = runAllRequest(metadata(), roots)
    expect(body.parallel).toBe(1)
    expect(body.groups).toBeUndefined()
  })

  it('leaves a phone as it was launched, unless its config sets a number', () => {
    const phone = { device: { platform: 'android' } }
    expect(runAllRequest(metadata(phone), roots).parallel).toBeUndefined()
    expect(
      runAllRequest(metadata(phone, { parallel: 2 }), roots).parallel
    ).toBe(2)
  })
})
