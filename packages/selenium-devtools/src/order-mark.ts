// A command's place in the page's order, just before the command's first driver request: with recordOrder on, the mark
// the page gives there; in an ordered replay, the wait there for the recorded events the command came after.

import { AsyncLocalStorage } from 'node:async_hooks'
import logger from '@wdio/logger'
import {
  afterOrderedCommand,
  errorMessage,
  isThenable,
  marksCommand,
  orderedReplay,
  placeCommand,
  prepareReplayPages,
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
import { inWaitPoll } from './wait-tracking.js'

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
export function elementsFound(command: unknown): Promise<unknown> | undefined {
  const params = (
    command as { getParameters?: () => unknown } | null
  )?.getParameters?.()
  const pending = pendingIn(params)
  return pending.length > 0 ? Promise.all(pending) : undefined
}

/** The implicit wait each driver last set (`setTimeout` with `implicit`), in ms: under one, a lookup waits on the page
 *  in the driver, where an ordered replay cannot answer a held request until it returns. */
const implicitWaits = new WeakMap<object, number>()

/** The lookups an implicit wait applies to, by their driver request names. */
const LOOKUPS: ReadonlySet<string> = new Set([
  'findElement',
  'findElements',
  'findChildElement',
  'findChildElements',
  'findElementsRelative',
  'findElementFromShadowRoot',
  'findElementsFromShadowRoot'
])

function noteImplicitWait(driver: object, command: unknown): void {
  if (commandName(command) !== 'setTimeout') {
    return
  }
  const implicit = (
    (command as { getParameters?: () => unknown }).getParameters?.() as
      { implicit?: unknown } | undefined
  )?.implicit
  if (typeof implicit === 'number') {
    implicitWaits.set(driver, implicit)
  }
}

/** Seeds a driver's implicit wait from its session's capabilities (`timeouts.implicit`); a later `setTimeouts`
 *  overrides it. A driver whose capabilities cannot be read keeps its finds treated as not waiting. */
export async function noteSessionImplicitWait(
  driver: SeleniumDriverLike
): Promise<void> {
  try {
    const capabilities = (await driver.getCapabilities?.()) as
      { get?: (name: string) => unknown } | undefined
    const implicit = (
      capabilities?.get?.('timeouts') as { implicit?: unknown } | undefined
    )?.implicit
    if (typeof implicit === 'number' && !implicitWaits.has(driver)) {
      implicitWaits.set(driver, implicit)
    }
  } catch (error) {
    log.debug(`session timeouts not read: ${errorMessage(error)}`)
  }
}

/** Whether a command waits on the page while it runs: a `driver.wait` poll, or a lookup under an implicit wait. Either
 *  is given, after its start, what the recording's page saw while it ran, since nothing else can release it then. */
function waitsOnPage(driver: object, command: unknown): boolean {
  return (
    inWaitPoll() ||
    (LOOKUPS.has(commandName(command)) && (implicitWaits.get(driver) ?? 0) > 0)
  )
}

export function commandName(command: unknown): string {
  const getName = (command as { getName?: () => unknown } | null)?.getName
  const name: unknown =
    typeof getName === 'function' ? getName.call(command) : undefined
  return typeof name === 'string' ? name : ''
}

/** Places a user command's first request in the page's order, sends it, and, for a command that waited on the page,
 *  notes where the page was when it returned. */
function sendInPlace(
  driver: SeleniumDriverLike,
  command: unknown,
  slot: OrderSlot,
  readMark: (driver: SeleniumDriverLike) => Promise<PageSeq | undefined>,
  original: (this: SeleniumDriverLike, command: unknown) => Promise<unknown>
): Promise<unknown> {
  const waits = waitsOnPage(driver, command)
  const found = elementsFound(command)
  const place = () => placeCommand(slot.command, waits, () => readMark(driver))
  const placed = found
    ? found.then(
        place,
        // The command fails on its own when its element is not found.
        () => undefined
      )
    : place()
  return placed
    .then((taken) => {
      slot.pageSeq = taken?.pageSeq
      slot.placedAt = taken?.placedAt
      return original.call(driver, command)
    })
    .then(async (result) => {
      // Where the page was when a command that waited on it returned: a replay releases only through there.
      if (waits && recordsOrder()) {
        slot.pageSeqEnd = await readMark(driver)
      }
      return result
    })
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
    noteImplicitWait(this, command)
    const slot = slots.getStore()
    if (!slot || slot.claimed) {
      return original.call(this, command)
    }
    slot.claimed = true
    if (!marksCommand(commandName(command))) {
      return original.call(this, command)
    }
    return sendInPlace(this, command, slot, readMark, original).finally(() =>
      afterOrderedCommand(slot.command)
    )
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

/** Before the collector's preload, which reads what this sets at document start, in a replayed rerun: guards the
 *  session's pages against requests the recording does not have and, when the run recorded its order, readies them to
 *  replay in it. A no-op outside a replay. */
export async function prepareReplaySession(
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
  await prepareReplayPages(
    seleniumOrderPage(driver, (script, args) => exec(script, ...args)),
    (level, message) => log[level](message)
  )
}
