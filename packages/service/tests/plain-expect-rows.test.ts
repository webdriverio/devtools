import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest'
import assert from 'node:assert'
import { expect as jestExpect } from 'expect'
import { _setGlobal, expect as globalsExpect } from '@wdio/globals'
import {
  ASSERT_PATCHED_SYMBOL,
  TRACKED_ASSERT_METHODS,
  type CapturedAssert
} from '@wdio/devtools-core'
import type { CommandLog } from '@wdio/devtools-shared'

// The capturer is mocked: these tests check which rows the service writes for
// an `expect`, and how; what the capturer does with a row is session.test's.
const capturer = vi.hoisted(() => ({
  pageResourceStore: {
    configure: vi.fn(),
    settle: vi.fn().mockResolvedValue(undefined)
  },
  captureAssertCommand: vi.fn(),
  captureExpectCommand: vi.fn(),
  replaceExpectCommand: vi.fn(),
  captureMatcherCommand: vi.fn(),
  coalesceAssertionIntoLastRead: vi.fn(),
  sendReplaceCommand: vi.fn(),
  failLastAction: vi.fn(),
  captureSource: vi.fn().mockResolvedValue(undefined),
  injectScript: vi.fn().mockResolvedValue(undefined),
  captureTrace: vi.fn().mockResolvedValue(undefined),
  settleBackground: vi.fn(),
  pageLoaded: vi.fn(async () => {}),
  sendUpstream: vi.fn(),
  mergeMetadata: vi.fn(),
  removePreload: vi.fn().mockResolvedValue(undefined),
  cleanup: vi.fn(),
  resetLastSelector: vi.fn(),
  resetRetryTracker: vi.fn(),
  beginAssertionSelector: vi.fn(),
  noteResolvedSelector: vi.fn(),
  selectorLocatedBy: vi.fn(),
  commandsLog: [] as unknown[],
  sources: new Map<string, string>()
}))
vi.mock('../src/session.js', () => ({
  SessionCapturer: vi.fn(function (this: unknown) {
    return capturer
  })
}))

const pushActionSnapshotAt = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined)
)
vi.mock('../src/action-snapshot.js', () => ({
  pushActionSnapshotAt,
  captureActionSnapshot: vi.fn().mockResolvedValue(null),
  settleAfterLastAction: vi.fn().mockResolvedValue(undefined)
}))

import DevToolsHookService from '../src/index.js'
import { AssertionTracker } from '../src/assertion-tracker.js'
import type { SessionCapturer } from '../src/session.js'
import type { ServiceOptions } from '../src/types.js'

const mockBrowser = {
  isBidi: true,
  sessionId: 's1',
  options: {},
  capabilities: {},
  takeScreenshot: vi.fn().mockResolvedValue('SHOT'),
  execute: vi
    .fn()
    .mockResolvedValue({ width: 1, height: 1, offsetLeft: 0, offsetTop: 0 }),
  on: vi.fn(),
  emit: vi.fn(),
  addCommand: vi.fn()
} as unknown as WebdriverIO.Browser

// before() wires node:assert capture; restore the real methods afterwards.
const ASSERT_MUT = assert as unknown as Record<string | symbol, unknown>
const originals: Record<string, unknown> = {}
for (const method of TRACKED_ASSERT_METHODS) {
  originals[method] = ASSERT_MUT[method]
}
afterAll(() => {
  delete ASSERT_MUT[ASSERT_PATCHED_SYMBOL]
  for (const method of TRACKED_ASSERT_METHODS) {
    ASSERT_MUT[method] = originals[method]
  }
})

// An element matcher fires the assertion hooks from inside the matcher, as
// expect-webdriverio's do (the runner awaits the service's hooks there).
let service: DevToolsHookService
jestExpect.extend({
  async toBeShown() {
    service.beforeAssertion({ matcherName: 'toBeShown' })
    await service.afterAssertion({
      matcherName: 'toBeShown',
      result: { pass: true }
    })
    return { pass: true, message: () => '' }
  }
})
jestExpect.extend({
  // What expect-webdriverio's matcher does when given its own options: its hooks
  // live in the default options the call replaced, so none fires.
  async toShowTextUnhooked() {
    return { pass: true, message: () => '' }
  },
  async toNeverAppear() {
    throw new Error('element was not found')
  }
})
/** A spec's `$('#user_value')`: its selector, and element commands. */
const specElement = {
  elementId: 'e1',
  selector: '#user_value',
  waitForExist: () => Promise.resolve(true)
}
type ElementMatchers = {
  toBeShown(): Promise<void>
  toShowTextUnhooked(): Promise<void>
  toNeverAppear(): Promise<void>
}

const host = globalThis as unknown as {
  expect?: unknown
  _wdioGlobals?: Map<string, unknown>
}
const vitestExpect = host.expect

/** A spec's `expect` reaches what the runner registered, as `@wdio/globals` does. */
const specExpect = globalsExpect as unknown as typeof jestExpect

const thrownBy = (fn: () => unknown): Error => {
  try {
    fn()
  } catch (err) {
    return err as Error
  }
  throw new Error('did not throw')
}

async function startService(options: ServiceOptions = { mode: 'live' }) {
  service = new DevToolsHookService(options)
  await service.before({} as never, [], mockBrowser)
  return service
}

const writtenRows = (): CommandLog[] =>
  capturer.captureExpectCommand.mock.calls.map(([row]) => row as CommandLog)

beforeEach(() => {
  vi.clearAllMocks()
  // What the runner does at session start.
  _setGlobal('expect', jestExpect, true)
})
afterEach(() => {
  host.expect = vitestExpect
})

describe('DevtoolsService: expect on a plain value', () => {
  it('records a passing matcher as a row at the expect call', async () => {
    await startService()
    service.beforeTest({ file: '/s.ts', title: 't', fullTitle: 't' })

    specExpect('hunter22').toMatch(/^.{6,}$/)

    const rows = writtenRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      command: 'expect.toMatch',
      args: ['/^.{6,}$/'],
      result: 'passed'
    })
    expect(rows[0].error).toBeUndefined()
    expect(rows[0].testUid).toBeDefined()
    expect(rows[0].callSource).toContain('plain-expect-rows.test.ts:')
    expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()
  })

  it('gives the global expect the same wrapper, so a call is recorded once', async () => {
    await startService()
    expect(host.expect).toBe(host._wdioGlobals?.get('expect'))
    ;(host.expect as typeof jestExpect)(1).toBe(1)
    expect(writtenRows()).toHaveLength(1)
  })

  it('records a failing matcher as one row carrying its message, and leaves the error jest threw', async () => {
    await startService()
    service.beforeTest({ file: '/s.ts', title: 't', fullTitle: 't' })

    const error = thrownBy(() => specExpect('abc').toMatch(/^.{6,}$/))
    expect(error.message).toBe(
      thrownBy(() => jestExpect('abc').toMatch(/^.{6,}$/)).message
    )
    await service.afterTest({ file: '/s.ts' } as never, undefined, {
      passed: false,
      error
    } as never)

    const rows = writtenRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].command).toBe('expect.toMatch')
    expect(rows[0].args).toEqual(['/^.{6,}$/'])
    expect(rows[0].error?.message).toContain('Expected pattern: /^.{6,}$/')
    expect(rows[0].error?.message).not.toContain('\u001b[')
    expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()
    expect(capturer.failLastAction).not.toHaveBeenCalled()
    // The page is added once the test ends, as a replacement of the same row.
    expect(rows[0].screenshot).toBe('SHOT')
    expect(capturer.sendReplaceCommand).toHaveBeenCalledWith(
      rows[0].timestamp,
      rows[0]
    )
  })

  it('keeps .not, .resolves and .rejects in the row name', async () => {
    await startService()

    specExpect('abc').not.toMatch(/z/)
    await specExpect(Promise.resolve(3)).resolves.toBe(3)
    await specExpect(Promise.reject(new Error('boom'))).rejects.toThrow('boom')

    expect(writtenRows().map((r) => [r.command, r.result])).toEqual([
      ['expect.not.toMatch', 'passed'],
      ['expect.resolves.toBe', 'passed'],
      ['expect.rejects.toThrow', 'passed']
    ])
  })

  it('leaves an element matcher to its assertion hooks, with no second row', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(true)
    await startService()

    await (
      specExpect({ elementId: 'e1' }) as unknown as ElementMatchers
    ).toBeShown()

    expect(capturer.coalesceAssertionIntoLastRead).toHaveBeenCalledTimes(1)
    expect(
      capturer.coalesceAssertionIntoLastRead.mock.calls[0]![0].command
    ).toBe('expect.toBeShown')
    expect(capturer.captureExpectCommand).not.toHaveBeenCalled()
  })

  it('folds an element matcher that fired no hook into the read it made, and only one made during the call', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(true)
    await startService()

    await (
      specExpect(specElement) as unknown as ElementMatchers
    ).toShowTextUnhooked()

    const [entry, , , ownCall] =
      capturer.coalesceAssertionIntoLastRead.mock.calls[0]!
    expect(entry.command).toBe('expect.toShowTextUnhooked')
    expect(ownCall).toBeTypeOf('object')
    expect(capturer.captureExpectCommand).not.toHaveBeenCalled()
  })

  it('folds the failed read of an element that never appeared, named by what the matcher looked for', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(true)
    capturer.selectorLocatedBy.mockReturnValueOnce('#late')
    await startService()

    await expect(
      (specExpect({}) as unknown as ElementMatchers).toNeverAppear()
    ).rejects.toThrow('not found')

    const [entry, , foldErrored] =
      capturer.coalesceAssertionIntoLastRead.mock.calls[0]!
    expect(entry.selector).toBe('#late')
    expect(foldErrored).toBe(true)
  })

  it('writes its own row for an element matcher that fired no hook and made no read', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(false)
    await startService()

    await (
      specExpect(specElement) as unknown as ElementMatchers
    ).toShowTextUnhooked()

    expect(capturer.captureExpectCommand).toHaveBeenCalledTimes(1)
  })

  it("nests a Cucumber step's plain-value rows in that step, and gives a failure no second row", async () => {
    await startService()
    service.beforeScenario({
      pickle: { uri: 'features/login.feature', name: 'logs in' }
    })
    service.beforeStep({ keyword: 'Then ', text: 'the password is long' })

    specExpect('hunter22').toMatch(/^.{6,}$/)
    const error = thrownBy(() => specExpect('abc').toMatch(/^.{6,}$/))
    // Cucumber hands the step's failure over as a string.
    await service.afterStep({ id: 'step-1' }, undefined, {
      passed: false,
      error: `Error: ${error.message}\n    at World.<anonymous> (/project/features/steps.ts:14:7)`
    })

    const rows = writtenRows()
    expect(rows.map((r) => r.command)).toEqual([
      'expect.toMatch',
      'expect.toMatch'
    ])
    expect(rows[0].stepUid).toBeDefined()
    expect(rows[1].stepUid).toBe(rows[0].stepUid)
    expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()
    expect(capturer.failLastAction).not.toHaveBeenCalled()
    expect(rows[1].screenshot).toBe('SHOT')
  })

  it('records nothing with captureAssertions: false, and leaves expect unwrapped', async () => {
    await startService({ mode: 'live', captureAssertions: false })
    service.beforeTest({ file: '/s.ts', title: 't', fullTitle: 't' })

    specExpect('abc').toMatch(/b/)
    thrownBy(() => specExpect('abc').toMatch(/z/))

    expect(host._wdioGlobals?.get('expect')).toBe(jestExpect)
    expect(capturer.captureExpectCommand).not.toHaveBeenCalled()
  })

  it('records nothing in telemetry, which observes no page', async () => {
    await startService({ mode: 'telemetry' })
    specExpect('abc').toMatch(/b/)
    expect(capturer.captureExpectCommand).not.toHaveBeenCalled()
  })

  it("leaves an expect that is not jest's (Jasmine's hybrid) as it is", async () => {
    const hybrid = () => ({})
    _setGlobal('expect', hybrid, true)
    await startService()
    expect(host._wdioGlobals?.get('expect')).toBe(hybrid)
    expect(host.expect).toBe(hybrid)
  })

  it('wraps an expect the runner registers again before the next test', async () => {
    await startService()
    _setGlobal('expect', jestExpect, true)
    service.beforeTest({ file: '/s.ts', title: 'next', fullTitle: 'next' })

    specExpect(1).toBe(1)

    expect(writtenRows()).toHaveLength(1)
  })
})

describe('AssertionTracker: a plain-value failure after the session was replaced', () => {
  it('keeps the row it wrote and adds no page from the replacement session', async () => {
    const takeScreenshot = vi.fn().mockResolvedValue('SHOT')
    const tracker = new AssertionTracker({
      getCapturer: () => capturer as unknown as SessionCapturer,
      getBrowser: () =>
        ({ ...mockBrowser, takeScreenshot }) as unknown as WebdriverIO.Browser,
      getTestUid: () => 'test-1',
      getStepUid: () => undefined,
      waitConditionId: () => undefined,
      sessionReplaced: () => true,
      options: { mode: 'trace' },
      actionSnapshots: []
    })
    const failure: CapturedAssert = {
      command: 'expect.toMatch',
      args: ['/z/'],
      result: undefined,
      error: new Error('expect(received).toMatch(expected)'),
      callSource: '/spec.ts:9',
      timestamp: 1_000
    }

    tracker.recordPlainMatcher(failure)
    await tracker.handleOutcome(
      new Error('\u001b[2mexpect(received).toMatch(expected)\u001b[22m')
    )

    expect(capturer.captureExpectCommand).toHaveBeenCalledTimes(1)
    expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()
    expect(takeScreenshot).not.toHaveBeenCalled()
    expect(pushActionSnapshotAt).not.toHaveBeenCalled()
    expect(capturer.sendReplaceCommand).not.toHaveBeenCalled()
  })
})

describe('AssertionTracker: where a plain-value row goes', () => {
  const trackerWith = (waitConditionId: () => number | undefined) =>
    new AssertionTracker({
      getCapturer: () => capturer as unknown as SessionCapturer,
      getBrowser: () => mockBrowser as unknown as WebdriverIO.Browser,
      getTestUid: () => 'test-1',
      getStepUid: () => undefined,
      waitConditionId,
      sessionReplaced: () => false,
      options: { mode: 'trace' },
      actionSnapshots: []
    })
  const call = (
    callSource: string,
    timestamp: number,
    command = 'expect.toBe'
  ): CapturedAssert => ({
    command,
    args: ['Done'],
    result: 'passed',
    error: undefined,
    callSource,
    timestamp
  })

  it("nests a wait condition's expect under the wait, one row each poll replaces", () => {
    vi.clearAllMocks()
    const tracker = trackerWith(() => 7)
    tracker.recordPlainMatcher(call('/spec.ts:9', 1_000))
    tracker.recordPlainMatcher(call('/spec.ts:9', 1_500))
    tracker.recordPlainMatcher(call('/spec.ts:9', 2_000))

    expect(capturer.captureExpectCommand).toHaveBeenCalledTimes(1)
    expect(capturer.captureExpectCommand.mock.calls[0]![0].parentId).toBe(7)
    expect(capturer.replaceExpectCommand).toHaveBeenCalledTimes(2)
    const [previous, latest] = capturer.replaceExpectCommand.mock.calls[1]!
    expect(previous.timestamp).toBe(1_500)
    expect(latest).toMatchObject({ timestamp: 2_000, parentId: 7 })
  })

  it('keeps one row per expect when a condition makes two', () => {
    vi.clearAllMocks()
    const tracker = trackerWith(() => 7)
    for (const poll of [1_000, 2_000, 3_000]) {
      tracker.recordPlainMatcher(call('/spec.ts:9', poll))
      tracker.recordPlainMatcher(call('/spec.ts:10', poll + 10))
    }

    expect(capturer.captureExpectCommand).toHaveBeenCalledTimes(2)
    expect(capturer.replaceExpectCommand).toHaveBeenCalledTimes(4)
  })

  it('leaves an expect outside any wait condition at the top level', () => {
    vi.clearAllMocks()
    const tracker = trackerWith(() => undefined)
    tracker.recordPlainMatcher(call('/spec.ts:12', 1_100))

    expect(capturer.replaceExpectCommand).not.toHaveBeenCalled()
    expect(
      capturer.captureExpectCommand.mock.calls[0]![0].parentId
    ).toBeUndefined()
  })

  it("starts over for the next wait, so one wait's row is not another's", () => {
    vi.clearAllMocks()
    let wait = 7
    const tracker = trackerWith(() => wait)
    tracker.recordPlainMatcher(call('/spec.ts:9', 1_000))
    wait = 8
    tracker.recordPlainMatcher(call('/spec.ts:9', 3_000))

    expect(capturer.captureExpectCommand).toHaveBeenCalledTimes(2)
    expect(capturer.replaceExpectCommand).not.toHaveBeenCalled()
  })

  it("keeps an outer wait's rows across a wait nested in its condition", () => {
    vi.clearAllMocks()
    let wait = 7
    const tracker = trackerWith(() => wait)
    for (const poll of [1_000, 2_000]) {
      wait = 7
      tracker.recordPlainMatcher(call('/spec.ts:9', poll))
      wait = 8
      tracker.recordPlainMatcher(call('/spec.ts:11', poll + 10))
    }

    expect(capturer.captureExpectCommand).toHaveBeenCalledTimes(2)
    expect(capturer.replaceExpectCommand).toHaveBeenCalledTimes(2)
  })

  it('folds nothing for a call made outside a wrapped matcher, which issued no read', () => {
    vi.clearAllMocks()
    trackerWith(() => undefined).recordPlainMatcher(
      call('/spec.ts:9', 1_000, 'expect.toHaveTitle')
    )
    expect(capturer.coalesceAssertionIntoLastRead).not.toHaveBeenCalled()
    expect(capturer.captureExpectCommand).toHaveBeenCalledTimes(1)
  })
})
