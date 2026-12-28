// @vitest-environment happy-dom
import type { ReactiveControllerHost } from 'lit'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  RerunOnSave,
  runForSave
} from '../src/components/sidebar/rerun-on-save.js'
import {
  FILE_SAVED_EVENT,
  RERUN_ON_SAVE_KEY
} from '../src/controller/constants.js'
import type { TestEntry } from '../src/components/sidebar/types.js'

const entry = (uid: string, rest: Partial<TestEntry> = {}): TestEntry => ({
  uid,
  label: uid,
  type: 'suite',
  children: [],
  ...rest
})

const LOGIN = '/repo/test/login.e2e.ts'
const CART = '/repo/test/cart.e2e.ts'
const HELPER = '/repo/test/login.page.ts'
const FEATURE = '/repo/features/login.feature'

const signsIn = entry('signs in', { type: 'test', specFile: LOGIN })
const login = entry('login', { specFile: LOGIN, children: [signsIn] })
const cart = entry('cart', { specFile: CART })
const roots = [login, cart]

const launched = (uid: string) => ({ uid, entryType: 'test' as const })

describe('runForSave', () => {
  it('reruns the entry launched last for its own file, or one that is no spec', () => {
    for (const file of [LOGIN, HELPER, `file://${LOGIN}`]) {
      expect(runForSave(file, roots, launched('signs in'))).toMatchObject({
        uid: 'signs in',
        entryType: 'test',
        specFile: LOGIN
      })
    }
  })

  it('reruns another spec file when that is the one saved', () => {
    expect(runForSave(CART, roots, launched('signs in'))?.uid).toBe('cart')
    expect(
      runForSave(CART, roots, { ...launched('a'), preserveBaseline: true })
    ).toMatchObject({ uid: 'cart', preserveBaseline: true })
  })

  it('keeps the baseline and the recorded network of a Preserve & Rerun', () => {
    const last = {
      ...launched('signs in'),
      preserveBaseline: true,
      replayFrom: 'signs in'
    }

    expect(runForSave(LOGIN, roots, last)).toMatchObject({
      preserveBaseline: true,
      replayFrom: 'signs in',
      liveIfNothingToReplay: true
    })
  })

  it('runs the saved spec when nothing was launched, unless it holds several suites', () => {
    expect(runForSave(LOGIN, roots, undefined)?.uid).toBe('login')
    expect(
      runForSave(LOGIN, [...roots, entry('b', { specFile: LOGIN })], undefined)
    ).toBeUndefined()
    expect(runForSave(HELPER, roots, undefined)).toBeUndefined()
  })

  it('reruns the only failed suite, or the only suite, when nothing was launched and the file is no spec', () => {
    const failed = { ...cart, state: 'failed' }

    expect(runForSave(HELPER, [login], undefined)?.uid).toBe('login')
    expect(runForSave(HELPER, [login, failed], undefined)?.uid).toBe('cart')
    expect(
      runForSave(HELPER, [{ ...login, state: 'failed' }, failed], undefined)
    ).toBeUndefined()
  })

  it('falls back to the saved spec when the entry launched last is gone', () => {
    expect(runForSave(LOGIN, roots, launched('renamed'))?.uid).toBe('login')
  })

  it('matches a spec the runner reports relative to its folder, by whole names', () => {
    const relative = entry('login', { specFile: 'test/login.e2e.ts' })

    expect(runForSave(LOGIN, [relative], undefined)?.uid).toBe('login')
    expect(
      runForSave(
        '/repo/test/relogin.e2e.ts',
        [entry('a', { specFile: 'login.e2e.ts' }), cart],
        undefined
      )
    ).toBeUndefined()
  })

  it('reruns the whole suite when the save renamed the test, or the file when it renamed the suite', () => {
    const last = { ...launched('signs in'), preserveBaseline: true }

    expect(runForSave(LOGIN, roots, last, ['signs in'])).toMatchObject({
      uid: 'login',
      label: 'login',
      preserveBaseline: true
    })
    const whole = runForSave(LOGIN, roots, last, ['login'])
    expect(whole).toMatchObject({ uid: 'login', specFile: LOGIN })
    expect(whole?.label).toBeUndefined()
    expect(
      runForSave(LOGIN, roots, undefined, ['login'])?.label
    ).toBeUndefined()
    expect(runForSave(LOGIN, roots, last, ['cart'])?.uid).toBe('signs in')
  })

  it('reruns the whole feature when the save may have moved the scenario', () => {
    const scenario = entry('valid user', {
      specFile: FEATURE,
      featureFile: FEATURE,
      featureLine: 7
    })
    const feature = entry('Login', { specFile: FEATURE, children: [scenario] })
    const last = { uid: 'valid user', entryType: 'suite' as const }

    expect(runForSave(FEATURE, [feature], last)?.uid).toBe('Login')
    expect(
      runForSave(FEATURE, [feature], { ...last, preserveBaseline: true })
    ).toMatchObject({ uid: 'Login', preserveBaseline: true })
    expect(runForSave('/repo/steps/login.ts', [feature], last)?.uid).toBe(
      'valid user'
    )
  })
})

describe('RerunOnSave', () => {
  let tree: TestEntry[]
  let runs: string[]
  let saves: RerunOnSave

  const passed = { start: 1, end: 2, state: 'passed' }
  const save = (file: string, recorded: boolean, renamed?: string[]) =>
    window.dispatchEvent(
      new CustomEvent(FILE_SAVED_EVENT, { detail: { file, recorded, renamed } })
    )
  /** The tree as the next update shows it. */
  const show = (rest: Partial<TestEntry>) => {
    tree = [{ ...login, children: [], ...rest }]
    saves.hostUpdated()
  }
  const running = { start: 1, state: 'running' }

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.setItem(RERUN_ON_SAVE_KEY, 'true')
    vi.stubGlobal('fetch', async () => new Response('{}'))
    runs = []
    const host = { addController() {}, requestUpdate() {} }
    saves = new RerunOnSave(host as unknown as ReactiveControllerHost, {
      entries: () => tree,
      launch: ({ uid, label }) => runs.push(label ?? `all of ${uid}`)
    })
    saves.hostConnected()
  })

  afterEach(() => {
    saves.hostDisconnected()
    localStorage.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('starts no endless rerun when each run writes a file as it ends', () => {
    show(passed)
    save(HELPER, false)
    for (let round = 0; round < runs.length && round < 6; round++) {
      show(running)
      show(passed)
      vi.advanceTimersByTime(150)
      save(HELPER, false)
    }
    expect(runs).toHaveLength(1)

    save(HELPER, false)
    expect(runs).toHaveLength(2)
  })

  it('waits for the first run to end, not for a gap between two of its tests', () => {
    show(running)
    save(LOGIN, true)
    show({ start: 1, state: 'passed' })
    vi.advanceTimersByTime(5000)
    expect(runs).toEqual([])

    show(passed)
    show(running)
    vi.advanceTimersByTime(5000)
    expect(runs).toEqual([])

    show(passed)
    vi.advanceTimersByTime(5000)
    expect(runs).toEqual(['login'])
  })

  it('runs once more for a helper saved while the run of an earlier save goes on', () => {
    const settled = () => {
      show(passed)
      vi.advanceTimersByTime(1500)
    }
    show(running)
    save(HELPER, false)
    settled()
    expect(runs).toHaveLength(1)

    show(running)
    save(HELPER, false)
    save('/repo/test/cart.page.ts', false)
    settled()
    expect(runs).toHaveLength(2)

    show(running)
    save(HELPER, false)
    save('/repo/test/cart.page.ts', false)
    settled()
    expect(runs).toHaveLength(2)
  })

  it('stops after a few runs that each write a new file', () => {
    show(running)
    for (let round = 0; round < 20; round++) {
      save(`/repo/test/user-${round}.ts`, false)
      show(passed)
      vi.advanceTimersByTime(1500)
      show(running)
    }
    expect(runs).toHaveLength(5)
  })

  it('does not go back to a name an earlier save took out', () => {
    show(passed)
    save(LOGIN, true, ['login'])
    save(LOGIN, true)
    expect(runs).toEqual(['all of login', 'all of login'])
  })

  it('runs every spec file saved during the first run, one after the other', () => {
    const both = (rest: Partial<TestEntry>) => {
      tree = [
        { ...login, children: [], ...rest },
        { ...cart, ...rest }
      ]
      saves.hostUpdated()
    }
    both(running)
    save(LOGIN, true)
    save(CART, true)
    save(LOGIN, true)
    save(CART, true)
    both(passed)
    vi.advanceTimersByTime(1500)
    expect(runs).toEqual(['login'])

    both(running)
    vi.advanceTimersByTime(5000)
    expect(runs).toEqual(['login'])
    both(passed)
    vi.advanceTimersByTime(1500)
    expect(runs).toEqual(['login', 'cart'])

    both(passed)
    vi.advanceTimersByTime(5000)
    expect(runs).toHaveLength(2)
  })

  it('starts nothing for a save that was waiting when it is switched off', () => {
    show(running)
    save(LOGIN, true)
    saves.toggle()
    show(passed)
    vi.advanceTimersByTime(5000)
    expect(runs).toEqual([])
  })
})
