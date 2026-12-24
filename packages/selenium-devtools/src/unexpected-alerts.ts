// The plugin's BiDi session leaves alerts open for the test to answer. One the test did not expect would then fail every
// later command, so it is dismissed after the first command it fails, as WebDriver does by default.

import { isCaptureCall, sessionOf, wrapExecute } from './row-shots.js'

/** The capabilities the plugin set to leave alerts open, and the sessions opened with them. */
const leftOpen = new WeakSet<object>()
const DISMISSES = Symbol('dismissesUnexpectedAlerts')

export function noteAlertsLeftOpen(capabilities: object): void {
  leftOpen.add(capabilities)
}

export function noteAlertSession(builder: unknown, driver: object): void {
  const capabilities = (
    builder as { getCapabilities?: () => object }
  ).getCapabilities?.()
  if (!capabilities || !leftOpen.has(capabilities)) {
    return
  }
  void sessionOf(driver).then((session) => session && leftOpen.add(session))
  wrapExecute(
    driver,
    DISMISSES,
    (original) =>
      async function dismissing(command) {
        try {
          return await original.call(this, command)
        } catch (err) {
          if (
            (err as Error)?.name === 'UnexpectedAlertOpenError' &&
            !isCaptureCall() &&
            leftOpen.has((await sessionOf(this)) ?? {})
          ) {
            const Command = command.constructor as new (name: string) => object
            const dismiss = new Command('dismissAlert')
            await original.call(this, dismiss).catch(() => {})
          }
          throw err
        }
      }
  )
}
