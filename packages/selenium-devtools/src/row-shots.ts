// Row screenshots, taken over BiDi beside the test. A command that can change the page drops the ones not taken yet, or waits
// for those worth it (`keepsShot`), so none shows a later page.

import { AsyncLocalStorage } from 'node:async_hooks'
import { seleniumShots, type PageShots } from '@wdio/devtools-core'
import { skipsCapture } from '@wdio/devtools-shared'

import { commandName, elementsFound } from './order-mark.js'
import type { Patchable, SeleniumDriverLike } from './types.js'

/** By the driver `build()` returned and by its session: awaiting that driver gives the test another object, which shares only the session. */
const shotsOf = new WeakMap<object, PageShots>()
const SHOTS_FIRST = Symbol('shotsFirst')

/** The last commands a page sees, which its rows' shots go before. */
const ENDS_PAGE: ReadonlySet<string> = new Set(['quit', 'close'])

/** Reads under their driver request names, which `skipsCapture` does not list. */
const DRIVER_READS: ReadonlySet<string> = new Set([
  'getCurrentWindowHandle',
  'getTimeout'
])

const captureCall = new AsyncLocalStorage<true>()

/** Runs a call of the plugin's own, which changes no page and which a shot itself makes, so it waits for none. */
export function asCapture<T>(run: () => T): T {
  return captureCall.run(true, run)
}

export const isCaptureCall = (): boolean => captureCall.getStore() === true

/** Before the test's first command and after the BiDi attach; a driver that cannot serve them keeps the classic call. */
export async function startRowShots(
  driver: SeleniumDriverLike,
  capabilities: unknown,
  calls: Parameters<typeof seleniumShots>[2]
): Promise<void> {
  const session = await sessionOf(driver)
  const shots = session && (await seleniumShots(driver, capabilities, calls))
  if (shots) {
    shotsOf.set(driver, shots).set(session, shots)
    holdPageChanges(driver)
  }
}

/** The shots of a driver or of its session; undefined when its rows take the classic one. */
export async function rowShotsOf(
  driver: object
): Promise<PageShots | undefined> {
  const session = shotsOf.has(driver) ? driver : await sessionOf(driver)
  return session && shotsOf.get(session)
}

export const rowShots = (driver: object): PageShots | undefined =>
  shotsOf.get(driver)

export async function sessionOf(driver: object): Promise<object | undefined> {
  const { getSession } = driver as { getSession?: () => Promise<object> }
  return getSession?.call(driver).catch(() => undefined)
}

/** The last page-changing command each driver was given, until it is sent: a test that awaits neither still has its next command sent after it. */
const heldBack = new WeakMap<object, Promise<unknown>>()

type Execute = (this: object, command: object) => Promise<unknown>

/** Wraps `WebDriver.execute`, every command's path to the driver, once per `mark`. The marks of the wrappers inside stay on it. */
export function wrapExecute(
  driver: object,
  mark: symbol,
  wrap: (original: Execute) => Execute
): void {
  let proto: object | null = driver
  while (proto && !Object.hasOwn(proto, 'execute')) {
    proto = Object.getPrototypeOf(proto)
  }
  const execute = (proto as Patchable | null)?.execute
  if (typeof execute !== 'function' || mark in execute) {
    return
  }
  ;(proto as Patchable).execute = Object.assign(
    wrap(execute as Execute),
    execute,
    { [mark]: true }
  )
}

/** Goes outside `patchExecuteForOrder`, so the wait is over before the command takes its place in the page's order. */
function holdPageChanges(driver: object): void {
  wrapExecute(
    driver,
    SHOTS_FIRST,
    (original) =>
      function shotsFirst(command) {
        const earlier = heldBack.get(this)
        const name = commandName(command)
        if (isCaptureCall()) {
          return original.call(this, command)
        }
        if (skipsCapture(name) || DRIVER_READS.has(name)) {
          return earlier
            ? earlier.then(() => original.call(this, command))
            : original.call(this, command)
        }
        // `findElement(x).click()` is called while the find runs, before the find's own row asks for its shot.
        const sent = Promise.resolve(earlier)
          .then(() => elementsFound(command))
          .catch(() => undefined)
          .then(() => rowShotsOf(this))
          .then((shots) =>
            ENDS_PAGE.has(name) ? shots?.settled() : shots?.beforeChange()
          )
          .then(() => ({ answer: original.call(this, command) }))
        const passed = sent
          .then(
            () => undefined,
            () => undefined
          )
          .finally(() => {
            if (heldBack.get(this) === passed) {
              heldBack.delete(this)
            }
          })
        heldBack.set(this, passed)
        return sent.then(({ answer }) => answer)
      }
  )
}
