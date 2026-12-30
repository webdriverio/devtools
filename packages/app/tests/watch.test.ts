// @vitest-environment happy-dom
import type { ReactiveControllerHost } from 'lit'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runForSave, Watch } from '../src/components/sidebar/watch.js'
import { FILE_SAVED_EVENT } from '../src/controller/constants.js'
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

const ranBy = (request: ReturnType<typeof runForSave>) =>
  request?.groups?.map((group) => group.map(({ uid }) => uid))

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

  it('runs every suite of the saved spec when nothing in it was launched', () => {
    const several = [...roots, entry('b', { specFile: LOGIN })]
    expect(runForSave(LOGIN, roots, undefined)?.uid).toBe('login')
    for (const last of [undefined, launched('cart')]) {
      expect(ranBy(runForSave(LOGIN, several, last))).toEqual([
        ['login'],
        ['b']
      ])
    }
    // Under its new name the runner finds it by its file only, which holds the other too.
    const whole = runForSave(LOGIN, several, undefined, ['b'])
    expect(whole).toMatchObject({ uid: 'b', fullTitle: undefined })
    expect(whole).not.toHaveProperty('groups')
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

  describe('after a run of several', () => {
    const test = (uid: string, specFile: string, state: string) =>
      entry(uid, { type: 'test', specFile, state })
    const tree = (a: string, b: string, c: string) => [
      entry('login', {
        specFile: LOGIN,
        children: [test('a', LOGIN, a), test('b', LOGIN, b)]
      }),
      entry('cart', { specFile: CART, children: [test('c', CART, c)] })
    ]
    const last = {
      ...launched('a'),
      groups: [[launched('a'), launched('b')], [launched('c')]]
    }

    it('reruns those that still fail for any other file, and all of them once none does', () => {
      expect(
        ranBy(runForSave(HELPER, tree('passed', 'failed', 'failed'), last))
      ).toEqual([['b'], ['c']])
      expect(
        ranBy(runForSave(HELPER, tree('passed', 'passed', 'passed'), last))
      ).toEqual([['a', 'b'], ['c']])
      const one = runForSave(HELPER, tree('passed', 'passed', 'failed'), last)
      expect(one).toMatchObject({ uid: 'c' })
      expect(one).not.toHaveProperty('groups')
    })

    // Regression: the save ended the run, and what it had yet to run never ran.
    it('takes along what had yet to finish', () => {
      expect(
        ranBy(runForSave(HELPER, tree('failed', 'running', 'pending'), last))
      ).toEqual([['a', 'b'], ['c']])
    })

    // Regression: they ran one after the other, as one suite, though the run had them beside each other.
    it('keeps the suites of one file apart', () => {
      const nested = [
        entry('file', {
          specFile: LOGIN,
          children: ['a', 'b'].map((uid) =>
            entry(`${uid} suite`, { children: [test(uid, LOGIN, 'failed')] })
          )
        })
      ]
      const apart = {
        ...launched('a'),
        groups: [[launched('a')], [launched('b')]]
      }
      expect(ranBy(runForSave(HELPER, nested, apart))).toEqual([['a'], ['b']])
    })

    it('reruns only those in the saved spec', () => {
      expect(
        ranBy(runForSave(LOGIN, tree('passed', 'failed', 'failed'), last))
      ).toEqual([['a', 'b']])
      expect(
        runForSave(CART, tree('failed', 'failed', 'passed'), last)?.uid
      ).toBe('c')
    })

    it('reruns the whole suite of a test the save renamed', () => {
      expect(
        runForSave(LOGIN, tree('failed', 'failed', 'failed'), last, ['b'])
      ).toMatchObject({ uid: 'login', entryType: 'suite' })
    })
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

describe('Watch', () => {
  let tree: TestEntry[]
  let runs: string[]
  let saves: Watch
  /** When the backend answers a launch: once its run has started. */
  let started: Promise<void> | undefined
  /** Whether a launch gets its turn, or a stop came first. */
  let turn: boolean
  let enabled: boolean

  const passed = { start: 1, end: 2, state: 'passed' }
  const save = (file: string, recorded: boolean, renamed?: string[]) =>
    window.dispatchEvent(
      new CustomEvent(FILE_SAVED_EVENT, {
        detail: { file, recorded, renamed }
      })
    )
  /** The tree as the next update shows it. */
  const show = (rest: Partial<TestEntry>) => {
    tree = [{ ...login, children: [], ...rest }]
    saves.hostUpdated()
  }
  const running = { start: 1, state: 'running' }

  beforeEach(() => {
    vi.useFakeTimers()
    enabled = true
    runs = []
    started = undefined
    turn = true
    const host = { addController() {}, requestUpdate() {} }
    saves = new Watch(host as unknown as ReactiveControllerHost, {
      enabled: () => enabled,
      entries: () => tree,
      launch: async ({ uid, label }) => {
        runs.push(label ?? `all of ${uid}`)
        await started
        return turn
      }
    })
    saves.hostConnected()
    // After Run all: something was rerun, and no one entry is the last.
    saves.launched(undefined, false)
  })

  afterEach(() => {
    saves.hostDisconnected()
    vi.useRealTimers()
  })

  it('starts no endless rerun when each run writes a file as it ends', async () => {
    show(passed)
    save(HELPER, false)
    for (let round = 0; round < runs.length && round < 6; round++) {
      show(running)
      show(passed)
      await vi.advanceTimersByTimeAsync(150)
      save(HELPER, false)
    }
    expect(runs).toHaveLength(1)

    save(HELPER, false)
    expect(runs).toHaveLength(2)
  })

  it('waits for the first run to end, not for a gap between two of its tests', async () => {
    show(running)
    save(LOGIN, true)
    show({ start: 1, state: 'passed' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(runs).toEqual([])

    show(passed)
    show(running)
    await vi.advanceTimersByTimeAsync(5000)
    expect(runs).toEqual([])

    show(passed)
    await vi.advanceTimersByTimeAsync(5000)
    expect(runs).toEqual(['login'])
  })

  it('runs once more for a helper saved while the run of an earlier save goes on', async () => {
    const settled = async () => {
      show(passed)
      await vi.advanceTimersByTimeAsync(1500)
    }
    show(running)
    save(HELPER, false)
    await settled()
    expect(runs).toHaveLength(1)

    show(running)
    save(HELPER, false)
    save('/repo/test/cart.page.ts', false)
    await settled()
    expect(runs).toHaveLength(2)

    show(running)
    save(HELPER, false)
    save('/repo/test/cart.page.ts', false)
    await settled()
    expect(runs).toHaveLength(2)
  })

  // Regression: the part one save repeated became the last run, and the next save knew of no other.
  it('keeps to a run of several, whatever part of it a save repeats', () => {
    const tests = ['a', 'b'].map((uid) =>
      entry(uid, { type: 'test', specFile: LOGIN, ...passed, state: 'failed' })
    )
    show({ ...passed, children: tests })
    const [a, b] = tests.map(({ uid }) => ({ ...launched(uid), label: uid }))
    saves.launched({ ...a, groups: [[a], [b]] }, false)
    saves.launched(b, true)
    save(HELPER, true)
    expect(runs).toEqual(['a'])

    saves.launched(b, false)
    save(HELPER, true)
    expect(runs).toEqual(['a', 'b'])
  })

  it('stops after a few runs that each write a new file', async () => {
    show(running)
    for (let round = 0; round < 20; round++) {
      save(`/repo/test/user-${round}.ts`, false)
      show(passed)
      await vi.advanceTimersByTimeAsync(1500)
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

  it('runs every spec file saved during the first run, one after the other', async () => {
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
    await vi.advanceTimersByTimeAsync(1500)
    expect(runs).toEqual(['login'])

    both(running)
    await vi.advanceTimersByTimeAsync(5000)
    expect(runs).toEqual(['login'])
    both(passed)
    await vi.advanceTimersByTimeAsync(1500)
    expect(runs).toEqual(['login', 'cart'])

    both(passed)
    await vi.advanceTimersByTimeAsync(5000)
    expect(runs).toHaveLength(2)
  })

  // Regression: both waited for the end of one run, and only one of those that wait goes.
  it('sends the next saved spec only once the run before it has started', async () => {
    const both = (rest: Partial<TestEntry>) => {
      tree = [
        { ...login, children: [], ...rest },
        { ...cart, ...rest }
      ]
      saves.hostUpdated()
    }
    let start = () => {}
    started = new Promise((resolve) => (start = resolve))
    both(running)
    save(LOGIN, true)
    save(CART, true)
    both(passed)
    await vi.advanceTimersByTimeAsync(1500)
    both(passed)
    await vi.advanceTimersByTimeAsync(5000)
    expect(runs).toEqual(['login'])

    start()
    await vi.advanceTimersByTimeAsync(0)
    both(passed)
    await vi.advanceTimersByTimeAsync(1500)
    expect(runs).toEqual(['login', 'cart'])
  })

  // Regression: the next waiting save started another run right after Stop.
  it.each(['pressed here', 'told by the refusal'])(
    'starts none of the waiting saves after a stop %s',
    async (how) => {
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
      if (how === 'pressed here') {
        saves.stopped()
      } else {
        turn = false
      }
      both(passed)
      await vi.advanceTimersByTimeAsync(1500)
      both(passed)
      await vi.advanceTimersByTimeAsync(5000)
      expect(runs).toEqual(how === 'pressed here' ? [] : ['login'])
    }
  )

  // Regression: the refusal of the stopped run dropped what was saved after Stop.
  it('keeps a save made after a stop while the stopped run is still refused', async () => {
    const both = (rest: Partial<TestEntry>) => {
      tree = [
        { ...login, children: [], ...rest },
        { ...cart, ...rest }
      ]
      saves.hostUpdated()
    }
    let refuse = () => {}
    started = new Promise((resolve) => (refuse = resolve))
    both(running)
    save(LOGIN, true)
    both(passed)
    await vi.advanceTimersByTimeAsync(1500)
    expect(runs).toEqual(['login'])

    saves.stopped()
    save(CART, true)
    turn = false
    refuse()
    await vi.advanceTimersByTimeAsync(0)
    turn = true
    both(passed)
    await vi.advanceTimersByTimeAsync(1500)
    expect(runs).toEqual(['login', 'cart'])
  })

  // Regression: the setting was read as a rerun was asked for, before that run had said its own.
  it('starts nothing once a rerun says the config turned it off, nor a save that waits', async () => {
    show(passed)
    enabled = false
    save(LOGIN, true)
    expect(runs).toEqual([])

    enabled = true
    show(running)
    save(LOGIN, true)
    enabled = false
    show(passed)
    await vi.advanceTimersByTimeAsync(5000)
    expect(runs).toEqual([])
  })

  it('does nothing before the first rerun, nor when the config turns it off', () => {
    const fresh = (on: boolean) => {
      saves.hostDisconnected()
      enabled = on
      saves = new Watch({ addController() {}, requestUpdate() {} } as never, {
        enabled: () => enabled,
        entries: () => tree,
        launch: async ({ uid }) => Boolean(runs.push(uid))
      })
      saves.hostConnected()
      show(passed)
    }
    fresh(true)
    save(LOGIN, true)
    expect(runs).toEqual([])
    saves.launched(undefined, false)
    save(LOGIN, true)
    expect(runs).toEqual(['login'])

    fresh(false)
    saves.launched(undefined, false)
    save(LOGIN, true)
    expect(runs).toEqual(['login'])
  })
})
