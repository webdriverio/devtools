import { describe, it, expect } from 'vitest'

import { fileRows } from '../src/components/sidebar/file-rows.js'
import type { TestEntry } from '../src/components/sidebar/types.js'

const suite = (uid: string, extra: Partial<TestEntry> = {}): TestEntry => ({
  uid,
  label: uid,
  type: 'suite',
  children: [],
  ...extra
})

describe('fileRows', () => {
  it("groups a file's root suites under one row named after the file", () => {
    const login = suite('Login', {
      specFile: '/repo/test/login.e2e.ts',
      state: 'passed',
      start: 100,
      end: 300
    })
    const failing = suite('Login (failing)', {
      specFile: '/repo/test/login.e2e.ts',
      state: 'failed',
      start: 50,
      end: 200
    })
    const [row] = fileRows([login, failing])

    expect(row.grouping).toBe(true)
    expect(row.file).toBe(true)
    expect(row.entry).toMatchObject({
      uid: 'file:/repo/test/login.e2e.ts',
      label: 'login.e2e.ts',
      suiteType: 'file',
      state: 'failed',
      start: 50,
      end: 300
    })
    expect(row.entry.children).toEqual([login, failing])
  })

  it('keeps files in the order their suites first appear', () => {
    const rows = fileRows([
      suite('a', { specFile: '/b.ts' }),
      suite('b', { specFile: '/a.ts' }),
      suite('c', { specFile: '/b.ts' })
    ])
    expect(rows.map((row) => row.entry.label)).toEqual(['b.ts', 'a.ts'])
    expect(rows[0].entry.children.map((c) => c.uid)).toEqual(['a', 'c'])
  })

  it("shows a file's only suite as the file's row when it already carries the file's name", () => {
    const module = suite('test_login.py', { specFile: '/repo/test_login.py' })
    expect(fileRows([module])).toEqual([
      { entry: module, file: true, grouping: false }
    ])
  })

  it('leaves a suite with no file as a root of its own', () => {
    const plain = suite('session')
    expect(fileRows([plain])).toEqual([
      { entry: plain, file: false, grouping: false }
    ])
  })

  it('reads a file as running while any suite runs, and as not ended', () => {
    const [row] = fileRows([
      suite('a', { specFile: '/f.ts', state: 'passed', end: 10 }),
      suite('b', { specFile: '/f.ts', state: 'running' })
    ])
    expect(row.entry.state).toBe('running')
    expect(row.entry.end).toBeUndefined()
  })

  it("takes a file below a root that names its runner's folder instead", () => {
    const step = suite('step', { type: 'test', specFile: '/repo/steps.js' })
    const scenario = suite('scenario', {
      specFile: '../../features/login.feature',
      children: [step]
    })
    const root = suite('feature', {
      specFile: '/repo/packages/selenium-devtools',
      children: [scenario]
    })

    const [row] = fileRows([root])
    expect(row.entry.label).toBe('login.feature')
    expect(row.entry.children).toEqual([root])
  })
})
