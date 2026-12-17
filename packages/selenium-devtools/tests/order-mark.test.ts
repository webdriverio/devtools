import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  configureOrderRecording,
  orderedReplay,
  prepareReplayPages,
  type OrderedReplay,
  type OrderPage
} from '@wdio/devtools-core'
import { ORDER_MARK_EXPRESSION, type PageSeq } from '@wdio/devtools-shared'

import { makeWrappedMethod } from '../src/driverPatcher.js'
import {
  inOrderSlot,
  newOrderSlot,
  noteSessionImplicitWait,
  patchExecuteForOrder,
  prepareReplaySession,
  readPageOrder
} from '../src/order-mark.js'
import type { SessionCapturer } from '../src/session.js'
import { inWaitPoll } from '../src/wait-tracking.js'
import type {
  CapturedCommand,
  DriverPatcherHooks,
  Patchable,
  SeleniumDriverLike
} from '../src/types.js'

// Mocked where core keeps its process's replay, so core's own command helpers run against it.
vi.mock('../../core/src/network-replay.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  orderedReplay: vi.fn(() => undefined),
  prepareReplayPages: vi.fn(async () => undefined)
}))

vi.mock('../src/wait-tracking.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  inWaitPoll: vi.fn(() => false)
}))

vi.mock('../src/helpers/utils.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getCallSourceFromStack: vi.fn(() => ({ callSource: 'spec.ts:1' }))
}))

const MARK = { doc: 1_796_000_000_000, seq: 3 }

const named = (name: string) => ({ getName: () => name })

type ReadMark = (driver: SeleniumDriverLike) => Promise<PageSeq | undefined>

/** A driver prototype whose execute logs each command it sends, with the order patch on it. */
function orderedDriver(readMark = vi.fn<ReadMark>(async () => MARK)) {
  const sent: string[] = []
  const proto: Patchable = {
    execute: vi.fn(async function (command: { getName: () => string }) {
      sent.push(command.getName())
      return 'ok'
    })
  }
  patchExecuteForOrder(proto, readMark)
  const driver = Object.create(proto) as SeleniumDriverLike & {
    execute: (command: unknown) => Promise<unknown>
  }
  return { driver, sent, readMark }
}

afterEach(() => {
  configureOrderRecording(false)
  vi.mocked(orderedReplay).mockReturnValue(undefined)
  vi.clearAllMocks()
})

/** An ordered replay running in this process, with the scheduler calls it gets; the scheduler itself is core's, tested there. */
function replaying() {
  const ordered = {
    beforeCommand: vi.fn(
      async (_command: string, onPlaced?: () => Promise<void>) => {
        await onPlaced?.()
      }
    ),
    whileWaiting: vi.fn(async () => {}),
    passThrough: vi.fn((_on: boolean) => {}),
    releaseHeld: vi.fn()
  }
  vi.mocked(orderedReplay).mockReturnValue(
    ordered as unknown as OrderedReplay // only the calls the command helpers make
  )
  return ordered
}

describe('order slots', () => {
  it('opens no slot unless the run records or replays order, so a run without either pays nothing', () => {
    expect(newOrderSlot('click')).toBeUndefined()
    configureOrderRecording(true)
    expect(newOrderSlot('click')).toEqual({ command: 'click', claimed: false })
    configureOrderRecording(false)
    replaying()
    expect(newOrderSlot('click')).toEqual({ command: 'click', claimed: false })
  })
})

describe('patchExecuteForOrder in an ordered replay', () => {
  it("releases the recorded events before the command's first request, under the command's own name, and reads no mark when not recording", async () => {
    const ordered = replaying()
    const order: string[] = []
    ordered.beforeCommand.mockImplementation(async (command, onPlaced) => {
      order.push(`release before ${command}`)
      await onPlaced?.()
    })
    const { driver, sent, readMark } = orderedDriver()
    await inOrderSlot(newOrderSlot('click'), async () => {
      await driver.execute(named('clickElement'))
      order.push(`sent ${sent.join(',')}`)
    })
    expect(order).toEqual(['release before click', 'sent clickElement'])
    expect(readMark).not.toHaveBeenCalled()
  })

  it('releases before reading the mark when it also records, so the replayed run is placed as the recorded one was', async () => {
    const ordered = replaying()
    configureOrderRecording(true)
    const order: string[] = []
    ordered.beforeCommand.mockImplementation(async (_command, onPlaced) => {
      order.push('release')
      await onPlaced?.()
    })
    const { driver } = orderedDriver(
      vi.fn<ReadMark>(async () => {
        order.push('mark')
        return MARK
      })
    )
    await inOrderSlot(newOrderSlot('click'), () =>
      driver.execute(named('clickElement'))
    )
    expect(order).toEqual(['release', 'mark'])
  })

  it('places a driver.wait poll at its own release, then gives it what the page saw while it polled', async () => {
    const ordered = replaying()
    const order: string[] = []
    ordered.beforeCommand.mockImplementation(async (command, onPlaced) => {
      order.push(`release before ${command}`)
      await onPlaced?.()
    })
    ordered.whileWaiting.mockImplementation(async () => {
      order.push('release while waiting')
    })
    vi.mocked(inWaitPoll).mockReturnValue(true)
    const { driver, sent } = orderedDriver()
    await inOrderSlot(newOrderSlot('isEnabled'), () =>
      driver.execute(named('isElementEnabled'))
    )
    vi.mocked(inWaitPoll).mockReturnValue(false)
    expect(order).toEqual(['release before isEnabled', 'release while waiting'])
    expect(sent).toEqual(['isElementEnabled'])
  })

  it('gives a lookup under an implicit wait what the page saw while it waited, and one without none', async () => {
    const ordered = replaying()
    const { driver } = orderedDriver()
    const find = () =>
      inOrderSlot(newOrderSlot('findElement'), () =>
        driver.execute(named('findElement'))
      )
    const setImplicit = (implicit: number) =>
      driver.execute({
        ...named('setTimeout'),
        getParameters: () => ({ implicit })
      })

    await find()
    expect(ordered.whileWaiting).not.toHaveBeenCalled()
    await setImplicit(5000)
    await find()
    expect(ordered.whileWaiting).toHaveBeenCalledTimes(1)
    // A click under the same implicit wait is not a lookup: what came after it is the next command's.
    await inOrderSlot(newOrderSlot('click'), () =>
      driver.execute(named('clickElement'))
    )
    expect(ordered.whileWaiting).toHaveBeenCalledTimes(1)
    await setImplicit(0)
    await find()
    expect(ordered.whileWaiting).toHaveBeenCalledTimes(1)
  })

  it('counts an implicit wait set in the session capabilities until a setTimeouts overrides it', async () => {
    const ordered = replaying()
    const { driver } = orderedDriver()
    ;(driver as { getCapabilities?: () => Promise<unknown> }).getCapabilities =
      async () => ({
        get: (name: string) =>
          name === 'timeouts' ? { implicit: 3000, script: 30000 } : undefined
      })
    const find = () =>
      inOrderSlot(newOrderSlot('findElement'), () =>
        driver.execute(named('findElement'))
      )
    await noteSessionImplicitWait(driver as never)
    await find()
    expect(ordered.whileWaiting).toHaveBeenCalledTimes(1)
    await driver.execute({
      ...named('setTimeout'),
      getParameters: () => ({ implicit: 0 })
    })
    await find()
    expect(ordered.whileWaiting).toHaveBeenCalledTimes(1)
  })

  it('reads where the page was when a command that waited on it returned, and not after any other', async () => {
    configureOrderRecording(true)
    const marks = [MARK, { doc: MARK.doc, seq: 9 }]
    const { driver } = orderedDriver(vi.fn<ReadMark>(async () => marks.shift()))
    vi.mocked(inWaitPoll).mockReturnValue(true)
    const poll = newOrderSlot('isEnabled')
    await inOrderSlot(poll, () => driver.execute(named('isElementEnabled')))
    vi.mocked(inWaitPoll).mockReturnValue(false)
    expect(poll?.pageSeq).toEqual(MARK)
    expect(poll?.pageSeqEnd).toEqual({ doc: MARK.doc, seq: 9 })

    const click = newOrderSlot('click')
    await inOrderSlot(click, () => driver.execute(named('clickElement')))
    expect(click?.pageSeqEnd).toBeUndefined()
  })

  it("answers a test script's page requests at once until the script ends, even when it fails", async () => {
    const ordered = replaying()
    const proto: Patchable = {
      execute: vi.fn(async () => {
        throw new Error('stale element')
      })
    }
    patchExecuteForOrder(proto, vi.fn<ReadMark>())
    const driver = Object.create(proto) as {
      execute: (command: unknown) => Promise<unknown>
    }
    await expect(
      inOrderSlot(newOrderSlot('executeScript'), () =>
        driver.execute(named('executeScript'))
      )
    ).rejects.toThrow('stale element')
    expect(ordered.passThrough.mock.calls.map(([on]) => on)).toEqual([
      false,
      true,
      false
    ])
  })
})

describe('patchExecuteForOrder', () => {
  it("reads the page's mark before a user command's first request, once", async () => {
    configureOrderRecording(true)
    const { driver, sent, readMark } = orderedDriver()
    const slot = newOrderSlot('click')
    await inOrderSlot(slot, async () => {
      await driver.execute(named('clickElement'))
      await driver.execute(named('getElementText'))
    })
    expect(readMark).toHaveBeenCalledTimes(1)
    expect(readMark).toHaveBeenCalledWith(driver)
    expect(sent).toEqual(['clickElement', 'getElementText'])
    expect(slot?.pageSeq).toEqual(MARK)
  })

  it('sends the command only once the mark is read, so the mark is from before it', async () => {
    configureOrderRecording(true)
    const order: string[] = []
    const { driver, sent } = orderedDriver(
      vi.fn(async () => {
        order.push(`mark after ${sent.length} sent`)
        return MARK
      })
    )
    await inOrderSlot(newOrderSlot('click'), () =>
      driver.execute(named('clickElement'))
    )
    expect(order).toEqual(['mark after 0 sent'])
  })

  it("lets the mark's own script through without reading a second mark", async () => {
    configureOrderRecording(true)
    const readMark = vi.fn<ReadMark>(async (d) => {
      // The fake driver carries the patched execute, which the type does not declare.
      const withExecute = d as unknown as {
        execute: (c: unknown) => Promise<unknown>
      }
      await withExecute.execute(named('executeScript'))
      return MARK
    })
    const { driver, sent } = orderedDriver(readMark)
    await inOrderSlot(newOrderSlot('click'), () =>
      driver.execute(named('clickElement'))
    )
    expect(readMark).toHaveBeenCalledTimes(1)
    expect(sent).toEqual(['executeScript', 'clickElement'])
  })

  it('waits for an element argument still being found, so the mark is read after the find ends', async () => {
    configureOrderRecording(true)
    const order: string[] = []
    let found!: (element: object) => void
    const element = new Promise<object>((resolve) => {
      found = resolve
    })
    const { driver } = orderedDriver(
      vi.fn<ReadMark>(async () => {
        order.push('mark')
        return MARK
      })
    )
    const command = {
      ...named('clickElement'),
      getParameters: () => ({ id: element })
    }
    const sending = inOrderSlot(newOrderSlot('click'), () =>
      driver.execute(command)
    )
    await Promise.resolve()
    order.push('found')
    found({})
    await sending
    expect(order).toEqual(['found', 'mark'])
  })

  it("waits for an element nested in a script's arguments before reading the mark", async () => {
    configureOrderRecording(true)
    const order: string[] = []
    let found!: (element: object) => void
    const element = new Promise<object>((resolve) => {
      found = resolve
    })
    const { driver } = orderedDriver(
      vi.fn<ReadMark>(async () => {
        order.push('mark')
        return MARK
      })
    )
    const command = {
      ...named('executeScript'),
      getParameters: () => ({ script: 'arguments[0].click()', args: [element] })
    }
    const sending = inOrderSlot(newOrderSlot('click'), () =>
      driver.execute(command)
    )
    await Promise.resolve()
    order.push('found')
    found({})
    await sending
    expect(order).toEqual(['found', 'mark'])
  })

  it('reads no mark for a command on an open alert, which a page script would dismiss', async () => {
    configureOrderRecording(true)
    const { driver, readMark } = orderedDriver()
    const slot = newOrderSlot('click')
    await inOrderSlot(slot, async () => {
      await driver.execute(named('acceptAlert'))
      await driver.execute(named('getTitle'))
    })
    expect(readMark).not.toHaveBeenCalled()
    expect(slot?.pageSeq).toBeUndefined()
  })

  it("reads no mark for the plugin's own requests, which run in no slot", async () => {
    configureOrderRecording(true)
    const { driver, readMark, sent } = orderedDriver()
    await driver.execute(named('executeScript'))
    expect(readMark).not.toHaveBeenCalled()
    expect(sent).toEqual(['executeScript'])
  })
})

describe('makeWrappedMethod with recordOrder', () => {
  function wrappedClick(readMark = vi.fn<ReadMark>(async () => MARK)) {
    const { driver } = orderedDriver(readMark)
    const onCommand = vi.fn<(cmd: CapturedCommand) => void>()
    const hooks = {
      onDriverCreated: () => {},
      onCommand,
      observesPage: () => true
    } as unknown as DriverPatcherHooks // A hooks stub: only the hooks makeWrappedMethod calls here
    const click = makeWrappedMethod(
      function (this: typeof driver) {
        // A user command reaches execute later, after its arguments resolve.
        return Promise.resolve().then(() => this.execute(named('clickElement')))
      },
      'click',
      false,
      hooks
    )
    return { driver, click, onCommand, readMark }
  }

  it("puts the page's mark on the command's row", async () => {
    configureOrderRecording(true)
    const { driver, click, onCommand } = wrappedClick()
    await click.call(driver)
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1))
    expect(onCommand.mock.calls[0]![0].pageSeq).toEqual(MARK)
  })

  it('starts the row once its place is taken, so the events placed before it end before it, in a replay and a recording', async () => {
    for (const replay of [true, false]) {
      configureOrderRecording(!replay)
      const ordered = replay ? replaying() : undefined
      let placedAt = 0
      const settle = async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        placedAt = Date.now()
      }
      ordered?.beforeCommand.mockImplementation(async (_command, onPlaced) => {
        await settle()
        await onPlaced?.()
      })
      const { driver, click, onCommand } = wrappedClick(
        vi.fn<ReadMark>(async () => {
          await settle()
          return MARK
        })
      )
      await click.call(driver)
      await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1))
      // An answer released (or seen by the page) during the 20 ms belongs before the command, as the order says.
      expect(onCommand.mock.calls[0]![0].startTime).toBeGreaterThanOrEqual(
        placedAt
      )
      vi.mocked(orderedReplay).mockReturnValue(undefined)
    }
  })

  it("reads the mark after the input gate's own requests, just before the command", async () => {
    configureOrderRecording(true)
    const log: string[] = []
    const { driver, sent, readMark } = orderedDriver(
      vi.fn<ReadMark>(async () => {
        log.push(`mark after ${sent.join(',') || 'nothing'}`)
        return MARK
      })
    )
    const onCommand = vi.fn<(cmd: CapturedCommand) => void>()
    const hooks = {
      onDriverCreated: () => {},
      onCommand,
      observesPage: () => true,
      // A focus switch: a request of the plugin's own, before the click.
      beforeInput: () => driver.execute(named('switchToWindow')).then(() => {})
    } as unknown as DriverPatcherHooks // A hooks stub: only the hooks makeWrappedMethod calls here
    const click = makeWrappedMethod(
      function (this: typeof driver) {
        return this.execute(named('clickElement'))
      },
      'click',
      true,
      hooks
    )
    await click.call(driver)
    expect(sent).toEqual(['switchToWindow', 'clickElement'])
    expect(log).toEqual(['mark after switchToWindow'])
    expect(readMark).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1))
    expect(onCommand.mock.calls[0]![0].pageSeq).toEqual(MARK)
  })

  it('reads no mark and adds none without recordOrder', async () => {
    const { driver, click, onCommand, readMark } = wrappedClick()
    await click.call(driver)
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1))
    expect(readMark).not.toHaveBeenCalled()
    expect(onCommand.mock.calls[0]![0]).not.toHaveProperty('pageSeq')
  })

  it('keeps a row without a mark when the page gives none', async () => {
    configureOrderRecording(true)
    const { driver, click, onCommand } = wrappedClick(
      vi.fn<ReadMark>(async () => undefined)
    )
    await click.call(driver)
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1))
    expect(onCommand.mock.calls[0]![0]).not.toHaveProperty('pageSeq')
  })
})

describe('readPageOrder', () => {
  afterEach(async () => {
    const { getDriverOriginals } = await import('../src/driverPatcher.js')
    delete getDriverOriginals().executeScript
  })

  const driverAnswering = (answer: unknown) =>
    ({
      executeScript: vi.fn(async () => answer)
    }) as unknown as SeleniumDriverLike // A driver stub: only executeScript is read

  function capturer(nativeApp = false) {
    return {
      isNativeAppSession: nativeApp,
      captureCalls: { run: (call: () => Promise<unknown>) => call() }
    } as unknown as SessionCapturer // A capturer stub: only what readPageOrder reads
  }

  it('reads the mark through the unpatched executeScript', async () => {
    const executeScript = vi.fn(async (_script: string) => MARK)
    const { getDriverOriginals } = await import('../src/driverPatcher.js')
    getDriverOriginals().executeScript = (_driver, script) =>
      executeScript(script)
    await expect(
      readPageOrder(capturer(), driverAnswering(null), 'trace')
    ).resolves.toEqual(MARK)
    expect(executeScript).toHaveBeenCalledWith(ORDER_MARK_EXPRESSION)
  })

  it('reads nothing on a native app, in telemetry, or before the capturer exists', async () => {
    const executeScript = vi.fn(async (_script: string) => MARK)
    const { getDriverOriginals } = await import('../src/driverPatcher.js')
    getDriverOriginals().executeScript = (_driver, script) =>
      executeScript(script)
    const driver = driverAnswering(null)
    await expect(
      readPageOrder(capturer(true), driver, 'trace')
    ).resolves.toBeUndefined()
    await expect(
      readPageOrder(capturer(), driver, 'telemetry')
    ).resolves.toBeUndefined()
    await expect(
      readPageOrder(undefined, driver, 'trace')
    ).resolves.toBeUndefined()
    expect(executeScript).not.toHaveBeenCalled()
  })
})

describe('prepareReplaySession', () => {
  afterEach(async () => {
    const { getDriverOriginals } = await import('../src/driverPatcher.js')
    delete getDriverOriginals().executeScript
  })

  const capturer = (nativeApp = false) =>
    ({
      isNativeAppSession: nativeApp,
      captureCalls: { run: (call: () => Promise<unknown>) => call() }
    }) as unknown as SessionCapturer // A capturer stub: only what prepareReplaySession reads

  it('readies the replay with a page whose steps go through the unpatched executeScript, so they never become rows', async () => {
    const executeScript = vi.fn(async (_script: string, _step: unknown) => ({
      doc: 2,
      seen: true,
      settled: true
    }))
    const { getDriverOriginals } = await import('../src/driverPatcher.js')
    getDriverOriginals().executeScript = (_driver, script, ...args) =>
      executeScript(script, args[0])
    await prepareReplaySession(capturer(), {} as SeleniumDriverLike, 'live')
    const page = vi.mocked(prepareReplayPages).mock.calls[0][0] as OrderPage
    const step = {
      step: 'fire' as const,
      event: { doc: 1, seq: 1, t: 0, kind: 'timer' as const },
      doc: 2
    }
    expect(await page.step(step)).toEqual({ doc: 2, seen: true, settled: true })
    expect(executeScript).toHaveBeenCalledWith(
      expect.stringContaining('orderReplay'),
      step
    )
  })

  it('readies nothing on a native app, in telemetry, before the capturer exists or without executeScript', async () => {
    const driver = {} as SeleniumDriverLike
    await prepareReplaySession(capturer(), driver, 'live')
    const { getDriverOriginals } = await import('../src/driverPatcher.js')
    getDriverOriginals().executeScript = async () => undefined
    await prepareReplaySession(capturer(true), driver, 'live')
    await prepareReplaySession(capturer(), driver, 'telemetry')
    await prepareReplaySession(undefined, driver, 'live')
    expect(prepareReplayPages).not.toHaveBeenCalled()
  })
})
