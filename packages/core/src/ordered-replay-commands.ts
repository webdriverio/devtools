// Where an ordered replay meets a framework's command hook: the part every adapter shares.

import { orderedReplay } from './network-replay.js'

/** Commands that run the test's own script in the page, which may wait on a request no later command can release. */
export const PAGE_SCRIPT_COMMANDS: ReadonlySet<string> = new Set([
  'execute',
  'executeAsync',
  'executeScript',
  'executeAsyncScript'
])

/**
 * Before a test command, in an ordered replay: releases what the recording's page saw before the command, and for a
 * command that waits on the page (`waits`), what it saw while the command ran. A test script's own requests are then
 * answered at once, until `afterOrderedCommand`. Resolves at once outside an ordered replay.
 */
export async function beforeOrderedCommand(
  command: string,
  waits = false
): Promise<void> {
  const ordered = orderedReplay()
  if (!ordered) {
    return
  }
  // A script the adapter saw no end of (`afterOrderedCommand`) ends when the next command starts.
  ordered.passThrough(false)
  await ordered.beforeCommand(command)
  if (waits) {
    await ordered.whileWaiting()
  }
  if (PAGE_SCRIPT_COMMANDS.has(command)) {
    ordered.passThrough(true)
  }
}

/** After a test command: a test script's page requests wait for their turn again. */
export function afterOrderedCommand(command: string): void {
  if (PAGE_SCRIPT_COMMANDS.has(command)) {
    orderedReplay()?.passThrough(false)
  }
}

/** At a test's end: whatever the replay still holds is answered, so nothing waits on a turn that will not come. */
export function endOrderedTest(): void {
  const ordered = orderedReplay()
  ordered?.passThrough(false)
  ordered?.releaseHeld()
}
