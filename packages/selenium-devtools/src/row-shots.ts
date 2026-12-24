import { AsyncLocalStorage } from 'node:async_hooks'

import type { Patchable } from './types.js'

const captureCall = new AsyncLocalStorage<true>()

/** Runs a call of the plugin's own, which changes no page and which a shot itself makes, so it waits for none. */
export function asCapture<T>(run: () => T): T {
  return captureCall.run(true, run)
}

export const isCaptureCall = (): boolean => captureCall.getStore() === true

export async function sessionOf(driver: object): Promise<object | undefined> {
  const { getSession } = driver as { getSession?: () => Promise<object> }
  return getSession?.call(driver).catch(() => undefined)
}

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
