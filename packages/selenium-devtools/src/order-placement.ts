// A command's place in the page's recorded order, with recordOrder on: the mark the page gives just before the command's first driver request.

import { AsyncLocalStorage } from 'node:async_hooks'
import logger from '@wdio/logger'
import {
  errorMessage,
  marksCommand,
  readOrderMark,
  recordsOrder
} from '@wdio/devtools-core'
import { observesPage, type PageSeq } from '@wdio/devtools-shared'

import { pageScript } from './capture-calls.js'
import { PATCHED_SYMBOL } from './constants.js'
import type { SessionCapturer } from './session.js'
import type { Patchable, SeleniumDriverLike } from './types.js'

const log = logger('@wdio/selenium-devtools:order')

/** One user command's mark, filled before the first request that command sends. */
export interface OrderSlot {
  claimed: boolean
  pageSeq?: PageSeq
}

const slots = new AsyncLocalStorage<OrderSlot>()

/** A slot for a user command, or none when the run records no order, so a run without it pays nothing. */
export function newOrderSlot(): OrderSlot | undefined {
  return recordsOrder() ? { claimed: false } : undefined
}

/** Runs a user command so every driver request it sends, however late, finds its slot. */
export function inOrderSlot<T>(slot: OrderSlot | undefined, run: () => T): T {
  return slot ? slots.run(slot, run) : run()
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as PromiseLike<unknown> | null)?.then === 'function'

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
    const mark = found
      ? found.then(
          () => readMark(this),
          // The command fails on its own when its element is not found.
          () => undefined
        )
      : readMark(this)
    return mark.then((pageSeq) => {
      slot.pageSeq = pageSeq
      return original.call(this, command)
    })
  }
  driverProto.execute = Object.assign(orderedExecute, {
    [PATCHED_SYMBOL]: true
  })
}

/** The page's mark through the unpatched executeScript under the capture guard; undefined where no page script runs. */
export function readPageOrder(
  capturer: SessionCapturer | undefined,
  driver: SeleniumDriverLike,
  mode: Parameters<typeof observesPage>[0]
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
