import { serializeError } from '@wdio/devtools-core'
import type { SerializedError } from '@wdio/devtools-shared'

// webdriver's WebDriverResponseError rewrites its message as
// `WebDriverError: <browser's message> when running "<endpoint>" with method "<M>"[ and args <...>]`
// and keeps no copy of the browser's text, so the row recovers it from that one documented shape.
const DECORATION_PREFIX = 'WebDriverError: '
const DECORATION_MARKER = ' when running "'
const DECORATION_TAIL = /^ when running "[^"]*" with method "[A-Z]+"/
// Cucumber hands the error's text with its stack below it.
const DECORATION_END = /^( and args |\n)/

/** The browser's own message in webdriver's rewritten one, so one failure reads the same on its row and on its test; any other message as it is. */
export function browserMessageOf(message: string): string {
  if (!message.startsWith(DECORATION_PREFIX)) {
    return message
  }
  const at = message.indexOf(DECORATION_MARKER, DECORATION_PREFIX.length)
  const tail = at === -1 ? undefined : DECORATION_TAIL.exec(message.slice(at))
  if (!tail) {
    return message
  }
  const rest = message.slice(at + tail[0].length)
  if (rest !== '' && !DECORATION_END.test(rest)) {
    return message
  }
  return message.slice(DECORATION_PREFIX.length, at)
}

/** A failed command's error as the row carries it: the browser's own message, serialized for the socket. */
export function serializeCommandError(
  error: Error | undefined
): SerializedError | undefined {
  const serialized = serializeError(error)
  return (
    serialized && {
      ...serialized,
      message: browserMessageOf(serialized.message)
    }
  )
}
