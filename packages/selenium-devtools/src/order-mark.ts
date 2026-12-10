// A command's place in the page's order, just before the command's first driver request: with recordOrder on, the mark
// the page gives there; in an ordered replay, the wait there for the recorded events the command came after.

import { AsyncLocalStorage } from 'node:async_hooks'
import logger from '@wdio/logger'
import {
  afterOrderedCommand,
  beforeOrderedCommand,
  errorMessage,
  isThenable,
  marksCommand,
  orderedReplay,
  prepareOrderedReplay,
  readOrderMark,
  recordsOrder,
  seleniumOrderPage
} from '@wdio/devtools-core'
import {
  observesPage,
  type DevToolsMode,
  type PageSeq
} from '@wdio/devtools-shared'

import { pageScript } from './capture-calls.js'
import { PATCHED_SYMBOL } from './constants.js'
import type { SessionCapturer } from './session.js'
import type { OrderSlot, Patchable, SeleniumDriverLike } from './types.js'

const log = logger('@wdio/selenium-devtools:order')

const slots = new AsyncLocalStorage<OrderSlot>()

/** A slot for a user command, or none when the run neither records nor replays an order, so it pays nothing. */
export function newOrderSlot(command: string): OrderSlot | undefined {
  return recordsOrder() || orderedReplay()
    ? { command, claimed: false }
    : undefined
}

/** Runs a user command so every driver request it sends, however late, finds its slot. */
export function inOrderSlot<T>(slot: OrderSlot | undefined, run: () => T): T {
  return slot ? slots.run(slot, run) : run()
}

/** Every pending value in a command's parameters, nested too (`executeScript(s, driver.findElement(x))`), as Selenium resolves them all before sending. */
function pendingIn(
  value: unknown,
  seen = new WeakSet<object>()
): PromiseLike<unknown>[] {
  if (isThenable(value)) {
    return [value]
  }
  if (!value || typeof value !== 'object' || seen.has(value)) {
    return []
  }
  seen.add(value)
  return Object.values(value).flatMap((item) => pendingIn(item, seen))
}

/** An element argument still being found (`findElement(x).click()`): the mark waits for it, or it would be read before the find ends. */
function elementsFound(command: unknown): Promise<unknown> | undefined {
  const params = (
    command as { getParameters?: () => unknown } | null
  )?.getParameters?.()
  const pending = pendingIn(params)
  return pending.length > 0 ? Promise.all(pending) : undefined
}

function commandName(command: unknown): string {
  const getName = (command as { getName?: () => unknown } | null)?.getName
  const name: unknown =
    typeof getName === 'function' ? getName.call(command) : undefined
  return typeof name === 'string' ? name : ''
}

/** The command's place: in an ordered replay, the recorded events before it are released first; then, recording, the
 *  page's mark is read, so a replayed run's marks follow the same order. */
async function place(
  slot: OrderSlot,
  driver: SeleniumDriverLike,
  readMark: (driver: SeleniumDriverLike) => Promise<PageSeq | undefined>
): Promise<PageSeq | undefined> {
  await beforeOrderedCommand(slot.command)
  return recordsOrder() ? readMark(driver) : undefined
}

/** Wraps `WebDriver.execute`, every command's path to the driver; only a user command's first request claims its slot, so the mark's own script passes through. */
export function patchExecuteForOrder(
  driverProto: Patchable,
  readMark: (driver: SeleniumDriverLike) => Promise<PageSeq | undefined>
): void {
  const execute = driverProto.execute
  if (typeof execute !== 'function' || PATCHED_SYMBOL in execute) {
    return
  }
  const original = execute as (
    this: SeleniumDriverLike,
    command: unknown
  ) => Promise<unknown>
  const orderedExecute = function orderedExecute(
    this: SeleniumDriverLike,
    command: unknown
  ): Promise<unknown> {
    const slot = slots.getStore()
    if (!slot || slot.claimed) {
      return original.call(this, command)
    }
    slot.claimed = true
    if (!marksCommand(commandName(command))) {
      return original.call(this, command)
    }
    const found = elementsFound(command)
    const placed = found
      ? found.then(
          () => place(slot, this, readMark),
          // The command fails on its own when its element is not found.
          () => undefined
        )
      : place(slot, this, readMark)
    return placed
      .then((pageSeq) => {
        slot.pageSeq = pageSeq
        return original.call(this, command)
      })
      .finally(() => afterOrderedCommand(slot.command))
  }
  driverProto.execute = Object.assign(orderedExecute, {
    [PATCHED_SYMBOL]: true
  })
}

/** The page's mark through the unpatched executeScript under the capture guard; undefined where no page script runs. */
export function readPageOrder(
  capturer: SessionCapturer | undefined,
  driver: SeleniumDriverLike,
  mode: DevToolsMode | undefined
): Promise<PageSeq | undefined> {
  if (!observesPage(mode) || !capturer || capturer.isNativeAppSession) {
    return Promise.resolve(undefined)
  }
  const exec = pageScript(capturer.captureCalls, driver, 'order mark')
  if (!exec) {
    return Promise.resolve(undefined)
  }
  return readOrderMark(exec, (error) =>
    log.debug(`order mark not read: ${errorMessage(error)}`)
  )
}

/** Before the collector's preload, whose replay mode reads the switch this sets at document start: readies a replayed
 *  rerun of a run that recorded its order to replay in it. A no-op for any other run. */
export async function prepareOrderedDriver(
  capturer: SessionCapturer | undefined,
  driver: SeleniumDriverLike,
  mode: DevToolsMode | undefined
): Promise<void> {
  if (!observesPage(mode) || !capturer || capturer.isNativeAppSession) {
    return
  }
  const exec = pageScript(capturer.captureCalls, driver, 'ordered replay')
  if (!exec) {
    return
  }
  await prepareOrderedReplay(
    seleniumOrderPage(driver, (script, args) => exec(script, ...args)),
    (level, message) => log[level](message)
  )
}
