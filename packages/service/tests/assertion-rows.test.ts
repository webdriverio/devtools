import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import assert from 'node:assert'
import {
  ASSERT_PATCHED_SYMBOL,
  TRACKED_ASSERT_METHODS
} from '@wdio/devtools-core'

// Mock the capturer: the service routes each expect matcher through
// coalesceAssertionIntoLastRead (fold into the matcher's read command) or, when
// there's no read to fold into, captureMatcherCommand (a fresh row). These tests
// assert that routing; the fold itself is a capturer unit test (session.test).
const capturer = vi.hoisted(() => ({
  pageResourceStore: {
    configure: vi.fn(),
    settle: vi.fn().mockResolvedValue(undefined)
  },
  captureAssertCommand: vi.fn(),
  captureMatcherCommand: vi.fn(),
  coalesceAssertionIntoLastRead: vi.fn(),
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

/** What a failed `expect(text).toContain('never')` throws: the bundled Jest matcher's error, called from a spec. */
function plainMatcherError(): Error {
  const error = Object.assign(
    new Error(
      'expect(received).toContain(expected) // indexOf\n\nExpected substring: "never"\nReceived string:    "some text"'
    ),
    { matcherResult: { pass: false } }
  )
  error.stack = [
    'Error: expect(received).toContain(expected)',
    '    at Object.toContain (/project/node_modules/expect/build/index.js:1:1)',
    '    at Context.<anonymous> (/project/specs/scroll.e2e.ts:9:19)'
  ].join('\n')
  return error
}

describe('DevtoolsService — expect.* assertion rows', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('folds the assertion into the matcher read (no fresh row or snapshot)', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(true)
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], mockBrowser)

    await service.afterAssertion({
      matcherName: 'toHaveText',
      expectedValue: 'Hi',
      result: { pass: false, message: () => 'nope' }
    })

    // Routed through the fold: the matcher's read becomes the expect row (it
    // already carries the correct callSource + screenshot + position).
    const [entry, isRead] =
      capturer.coalesceAssertionIntoLastRead.mock.calls[0]!
    expect(entry.command).toBe('expect.toHaveText')
    expect(entry.error).toMatchObject({ message: 'nope' })
    expect(isRead('getText')).toBe(true)
    expect(isRead('click')).toBe(false)
    // No duplicate fresh row, no fresh screenshot/snapshot.
    expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()
    expect(pushActionSnapshotAt).not.toHaveBeenCalled()
  })

  it('starts the expect row when the matcher began, before its retries', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(true)
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], mockBrowser)
    vi.spyOn(Date, 'now').mockReturnValue(1_000)
    service.beforeAssertion({ matcherName: 'toHaveText', expectedValue: 'Hi' })
    vi.spyOn(Date, 'now').mockReturnValue(11_000)

    await service.afterAssertion({
      matcherName: 'toHaveText',
      expectedValue: 'Hi',
      result: { pass: false, message: () => 'nope' }
    })
    vi.restoreAllMocks()

    const [entry] = capturer.coalesceAssertionIntoLastRead.mock.calls[0]!
    expect(entry.startTime).toBe(1_000)
  })

  it('trace fallback: fresh row + screenshot + DOM snapshot when there is no read to fold', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(false)
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], mockBrowser)

    await service.afterAssertion({
      matcherName: 'toBe',
      expectedValue: 1,
      result: { pass: true }
    })

    const entry = capturer.captureMatcherCommand.mock.calls[0]![0]
    expect(entry.command).toBe('expect.toBe')
    expect(entry.screenshot).toBe('SHOT')
    expect(pushActionSnapshotAt).toHaveBeenCalledWith(
      mockBrowser,
      'expect.toBe',
      entry.timestamp,
      expect.any(Array)
    )
  })

  // Regression: `toHaveUrl` reads the address without a row, so its assertion had no line in the spec to open.
  it('places a matcher whose read wrote no row at the line that called it', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(false)
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)
    service.beforeAssertion({ matcherName: 'toHaveUrl' })
    await service.afterAssertion({
      matcherName: 'toHaveUrl',
      result: { pass: false, message: () => 'nope' }
    })
    expect(capturer.captureMatcherCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        callSource: expect.stringMatching(/assertion-rows\.test\.ts:\d+:\d+$/)
      })
    )
  })

  it('live fallback: keeps the screenshot but pushes no DOM snapshot', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(false)
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)

    await service.afterAssertion({
      matcherName: 'toBe',
      expectedValue: 1,
      result: { pass: true }
    })

    const entry = capturer.captureMatcherCommand.mock.calls[0]![0]
    expect(entry.screenshot).toBe('SHOT')
    expect(pushActionSnapshotAt).not.toHaveBeenCalled()
  })

  it('captureAssertions: false emits nothing (no fold, no fresh row)', async () => {
    const service = new DevToolsHookService({
      mode: 'trace',
      captureAssertions: false
    })
    await service.before({} as never, [], mockBrowser)

    await service.afterAssertion({
      matcherName: 'toExist',
      result: { pass: true }
    })

    expect(capturer.coalesceAssertionIntoLastRead).not.toHaveBeenCalled()
    expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()
    expect(pushActionSnapshotAt).not.toHaveBeenCalled()
  })

  it('telemetry takes no screenshot and logs no row for a matcher it cannot fold', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(false)
    const service = new DevToolsHookService({ mode: 'telemetry' })
    await service.before({} as never, [], mockBrowser)

    await service.beforeAssertion({ matcherName: 'toBe', expectedValue: 1 })
    await service.afterAssertion({
      matcherName: 'toBe',
      expectedValue: 1,
      result: { pass: true }
    })
    await service.afterTest({ file: '/s.ts' } as never, undefined, {
      passed: false,
      error: new Error('boom')
    } as never)

    expect(mockBrowser.takeScreenshot).not.toHaveBeenCalled()
    expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()
    expect(capturer.failLastAction).not.toHaveBeenCalled()
  })

  it('afterAssertion clears the armed matcher so test end does not re-synthesize', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(true)
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)

    service.beforeAssertion({ matcherName: 'toHaveText', expectedValue: 'Hi' })
    await service.afterAssertion({
      matcherName: 'toHaveText',
      expectedValue: 'Hi',
      // a real matcher failure carries matcherResult, so failLastAction skips it
      result: { pass: false, message: () => 'nope' }
    })
    // afterAssertion fired → pending cleared; test end must not fold again.
    await service.afterTest({ file: '/s.ts' } as never, undefined, {
      error: Object.assign(new Error('nope'), {
        matcherResult: { pass: false }
      })
    } as never)

    expect(capturer.coalesceAssertionIntoLastRead).toHaveBeenCalledTimes(1)
    expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()
  })

  it('hard-throw (no afterAssertion): folds the throwing read into a failing expect row', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(true)
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)

    // Matcher armed, then getText hard-threw → afterAssertion never fires.
    service.beforeAssertion({
      matcherName: 'toHaveText',
      expectedValue: 'Your username is invalid!'
    })
    await service.afterTest({ file: '/s.ts' } as never, undefined, {
      error: new Error('element ("#flash") still not existing')
    } as never)

    const [entry, , foldErrored] =
      capturer.coalesceAssertionIntoLastRead.mock.calls[0]!
    expect(entry.command).toBe('expect.toHaveText')
    expect(entry.args).toEqual(['Your username is invalid!'])
    expect(entry.error.message).toContain('still not existing')
    expect(foldErrored).toBe(true) // folds even though the read carries an error
    expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()
  })

  it('hard-throw with no read to fold: emits a fresh failing expect row', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(false)
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)

    service.beforeAssertion({ matcherName: 'toBeDisplayed' })
    await service.afterTest({ file: '/s.ts' } as never, undefined, {
      error: new Error('element not found')
    } as never)

    const entry = capturer.captureMatcherCommand.mock.calls[0]![0]
    expect(entry.command).toBe('expect.toBeDisplayed')
    expect(entry.error.message).toContain('element not found')
  })

  it('gives a failed expect on a plain value, which fires no hook, its own row at the expect call', async () => {
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)

    await service.afterTest({ file: '/s.ts' } as never, undefined, {
      error: plainMatcherError()
    } as never)

    const entry = capturer.captureMatcherCommand.mock.calls[0]![0]
    expect(entry.command).toBe('expect.toContain')
    expect(entry.args).toEqual([])
    expect(entry.error.message).toContain('Expected substring: "never"')
    expect(entry.callSource).toBe('/project/specs/scroll.e2e.ts:9')
    expect(entry.screenshot).toBe('SHOT')
    expect(capturer.failLastAction).not.toHaveBeenCalled()
  })

  it('records a plain-value failure in the next test after an earlier test recorded its own', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(true)
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)

    service.beforeAssertion({ matcherName: 'toHaveText', expectedValue: 'Hi' })
    await service.afterAssertion({
      matcherName: 'toHaveText',
      expectedValue: 'Hi',
      result: { pass: false, message: () => 'nope' }
    })
    await service.afterTest({ file: '/s.ts' } as never, undefined, {
      error: Object.assign(new Error('nope'), {
        matcherResult: { pass: false }
      })
    } as never)
    expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()

    service.beforeTest({ file: '/s.ts', title: 'next', fullTitle: 'next' })
    await service.afterTest({ file: '/s.ts' } as never, undefined, {
      error: plainMatcherError()
    } as never)

    expect(capturer.captureMatcherCommand).toHaveBeenCalledTimes(1)
    expect(capturer.captureMatcherCommand.mock.calls[0]![0].command).toBe(
      'expect.toContain'
    )
  })

  it("gives a failed Cucumber step's plain-value expect its own row in that step, from the string the step hands over", async () => {
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)
    service.beforeScenario({
      pickle: { uri: 'features/hello.feature', name: 'says hello' }
    })
    service.beforeStep({ text: 'the page says hello' })

    await service.afterStep({ id: 'step-1' }, undefined, {
      passed: false,
      error: [
        'Error: expect(received).toContain(expected) // indexOf',
        '',
        'Expected substring: "never"',
        '    at World.<anonymous> (/project/features/steps.ts:14:7)'
      ].join('\n')
    })

    const entry = capturer.captureMatcherCommand.mock.calls[0]![0]
    expect(entry.command).toBe('expect.toContain')
    expect(entry.callSource).toBe('/project/features/steps.ts:14')
    expect(entry.stepUid).toBeDefined()
    expect(capturer.failLastAction).not.toHaveBeenCalled()
  })

  it('points a plain-value failure at no element an earlier command resolved', async () => {
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)

    await service.afterTest({ file: '/s.ts' } as never, undefined, {
      error: plainMatcherError()
    } as never)

    // The capturer's saved selector is cleared before the row takes it.
    const cleared = capturer.beginAssertionSelector.mock.invocationCallOrder
    const recorded = capturer.captureMatcherCommand.mock.invocationCallOrder[0]!
    expect(cleared.some((order) => order < recorded)).toBe(true)
    expect(capturer.captureMatcherCommand.mock.calls[0]![0].selector).toBe(
      undefined
    )
  })

  it('records a plain-value failure that ends a test after the test caught an earlier matcher failure', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(true)
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)

    service.beforeAssertion({ matcherName: 'toHaveText', expectedValue: 'Hi' })
    await service.afterAssertion({
      matcherName: 'toHaveText',
      expectedValue: 'Hi',
      result: { pass: false, message: () => 'nope' }
    })
    await service.afterTest({ file: '/s.ts' } as never, undefined, {
      error: plainMatcherError()
    } as never)

    expect(capturer.captureMatcherCommand).toHaveBeenCalledTimes(1)
    expect(capturer.captureMatcherCommand.mock.calls[0]![0].command).toBe(
      'expect.toContain'
    )
  })

  it("gives a Cucumber step's recorded matcher failure no second mark", async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(true)
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)

    service.beforeAssertion({ matcherName: 'toHaveText', expectedValue: 'Hi' })
    await service.afterAssertion({
      matcherName: 'toHaveText',
      expectedValue: 'Hi',
      result: { pass: false, message: () => 'Expect $(`h1`) to have text' }
    })
    await service.afterStep({ id: 'step-1' }, undefined, {
      passed: false,
      error:
        'Error: Expect $(`h1`) to have text\n    at World.<anonymous> (/project/features/steps.ts:14:7)'
    })

    expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()
    expect(capturer.failLastAction).not.toHaveBeenCalled()
  })

  it('nested matcher aliases fold once (toBeChecked→toBeSelected)', async () => {
    capturer.coalesceAssertionIntoLastRead.mockReturnValue(true)
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as never, [], mockBrowser)

    // toBeChecked delegates to toBeSelected — before/after fire twice, nested.
    service.beforeAssertion({ matcherName: 'toBeChecked' })
    service.beforeAssertion({ matcherName: 'toBeSelected' })
    await service.afterAssertion({
      matcherName: 'toBeSelected',
      result: { pass: true }
    })
    await service.afterAssertion({
      matcherName: 'toBeChecked',
      result: { pass: true }
    })

    // Only the outer afterAssertion emits — one row, labelled by the alias.
    expect(capturer.coalesceAssertionIntoLastRead).toHaveBeenCalledTimes(1)
    expect(
      capturer.coalesceAssertionIntoLastRead.mock.calls[0]![0].command
    ).toBe('expect.toBeChecked')
  })
})

describe('AssertionTracker — a plain-value failure after the session was replaced', () => {
  it('records the row without a screenshot or snapshot of the replacement session', async () => {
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
    vi.clearAllMocks()

    await tracker.handleOutcome(plainMatcherError())

    const entry = capturer.captureMatcherCommand.mock.calls[0]![0]
    expect(entry.command).toBe('expect.toContain')
    expect(entry.screenshot).toBeUndefined()
    expect(takeScreenshot).not.toHaveBeenCalled()
    expect(pushActionSnapshotAt).not.toHaveBeenCalled()
  })
})
