import { afterEach, describe, expect, it, vi } from 'vitest'
import { configureOrderRecording } from '@wdio/devtools-core'
import { ORDER_MARK_EXPRESSION, type PageSeq } from '@wdio/devtools-shared'

import { makeWrappedMethod } from '../src/driverPatcher.js'
import {
  inOrderSlot,
  newOrderSlot,
  patchExecuteForOrder,
  readPageOrder
} from '../src/order-placement.js'
import type { SessionCapturer } from '../src/session.js'
import type {
  CapturedCommand,
  DriverPatcherHooks,
  Patchable,
  SeleniumDriverLike
} from '../src/types.js'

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

afterEach(() => configureOrderRecording(false))

describe('order slots', () => {
  it('opens no slot unless the run records order, so a run without it pays nothing', () => {
    expect(newOrderSlot()).toBeUndefined()
    configureOrderRecording(true)
    expect(newOrderSlot()).toEqual({ claimed: false })
  })
})

describe('patchExecuteForOrder', () => {
  it("reads the page's mark before a user command's first request, once", async () => {
    configureOrderRecording(true)
    const { driver, sent, readMark } = orderedDriver()
    const slot = newOrderSlot()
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
    await inOrderSlot(newOrderSlot(), () =>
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
    await inOrderSlot(newOrderSlot(), () =>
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
    const sending = inOrderSlot(newOrderSlot(), () => driver.execute(command))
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
    const sending = inOrderSlot(newOrderSlot(), () => driver.execute(command))
    await Promise.resolve()
    order.push('found')
    found({})
    await sending
    expect(order).toEqual(['found', 'mark'])
  })

  it('reads no mark for a command on an open alert, which a page script would dismiss', async () => {
    configureOrderRecording(true)
    const { driver, readMark } = orderedDriver()
    const slot = newOrderSlot()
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
