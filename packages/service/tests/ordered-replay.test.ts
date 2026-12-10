import { describe, it, expect, vi, beforeEach } from 'vitest'
import type * as Core from '@wdio/devtools-core'

const ordered = {
  beforeCommand: vi.fn(async (_command: string) => {}),
  whileWaiting: vi.fn(async () => {}),
  releaseHeld: vi.fn(),
  passThrough: vi.fn()
}
let running: typeof ordered | undefined
const prepareOrderedReplay = vi.fn(async (..._args: unknown[]) => undefined)

// Core's command helpers read core's own replay, so they are stood in for over `running`, with the same calls.
vi.mock('@wdio/devtools-core', async (importOriginal) => {
  const core = await importOriginal<typeof Core>()
  return {
    ...core,
    orderedReplay: () => running,
    prepareOrderedReplay: (...args: unknown[]) => prepareOrderedReplay(...args),
    beforeOrderedCommand: async (command: string) => {
      running?.passThrough(false)
      await running?.beforeCommand(command)
      if (core.PAGE_SCRIPT_COMMANDS.has(command)) {
        running?.passThrough(true)
      }
    },
    afterOrderedCommand: (command: string) => {
      if (core.PAGE_SCRIPT_COMMANDS.has(command)) {
        running?.passThrough(false)
      }
    },
    endOrderedTest: () => {
      running?.passThrough(false)
      running?.releaseHeld()
    }
  }
})

const { OrderedReplayHooks, prepareOrderedSession } =
  await import('../src/ordered-replay.js')

beforeEach(() => {
  vi.clearAllMocks()
  running = ordered
})

describe('OrderedReplayHooks', () => {
  it('releases before each top-level command, and while a top-level wait polls', async () => {
    const hooks = new OrderedReplayHooks()
    await hooks.beforeCommand('waitForEnabled', true)
    await hooks.beforeCommand('isElementEnabled', false)
    expect(ordered.beforeCommand).toHaveBeenCalledWith('waitForEnabled')
    expect(ordered.whileWaiting).toHaveBeenCalledTimes(1)
  })

  it('releases inside an action only while its own implicit wait polls', async () => {
    const hooks = new OrderedReplayHooks()
    await hooks.beforeCommand('click', true)
    await hooks.beforeCommand('elementClick', false)
    expect(ordered.whileWaiting).not.toHaveBeenCalled()
    await hooks.beforeCommand('waitForExist', false)
    expect(ordered.whileWaiting).toHaveBeenCalledTimes(1)
  })

  it('places an expect matcher by its row, and treats its polling reads as the matcher waiting', async () => {
    const hooks = new OrderedReplayHooks()
    await hooks.beginAssertion('toHaveText')
    await hooks.beforeCommand('getText', true)
    await hooks.beforeCommand('getText', true)
    expect(ordered.beforeCommand.mock.calls).toEqual([['expect.toHaveText']])
    expect(ordered.whileWaiting).toHaveBeenCalledTimes(2)
    hooks.endAssertion()
    await hooks.beforeCommand('click', true)
    expect(ordered.beforeCommand).toHaveBeenLastCalledWith('click')
  })

  it("answers a test script's requests at once while it runs in the page", async () => {
    const hooks = new OrderedReplayHooks()
    await hooks.beforeCommand('executeAsync', true)
    expect(ordered.passThrough).toHaveBeenLastCalledWith(true)
    hooks.afterCommand('getTitle')
    expect(ordered.passThrough).toHaveBeenCalledTimes(2)
    hooks.afterCommand('executeAsync')
    expect(ordered.passThrough).toHaveBeenLastCalledWith(false)
  })

  it('does nothing outside an ordered replay', async () => {
    running = undefined
    const hooks = new OrderedReplayHooks()
    await hooks.beforeCommand('click', true)
    hooks.endTest()
    expect(ordered.beforeCommand).not.toHaveBeenCalled()
    expect(ordered.releaseHeld).not.toHaveBeenCalled()
  })

  it('answers what is still held when a test ends', () => {
    new OrderedReplayHooks().endTest()
    expect(ordered.releaseHeld).toHaveBeenCalled()
  })
})

describe('prepareOrderedSession', () => {
  it('prepares a BiDi session only', async () => {
    await prepareOrderedSession({ isBidi: false } as never)
    expect(prepareOrderedReplay).not.toHaveBeenCalled()
    await prepareOrderedSession({ isBidi: true } as never)
    expect(prepareOrderedReplay).toHaveBeenCalledTimes(1)
  })
})
