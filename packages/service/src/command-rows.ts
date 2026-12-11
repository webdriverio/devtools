import { orderedReplay, recordsOrder } from '@wdio/devtools-core'
import { isWaitCommand, startsBackend } from '@wdio/devtools-shared'

import type { SessionCapturer } from './session.js'
import { resolveCallSourceFromFrame, specFrameBelow } from './call-source.js'
import { isUserSpecFile } from './utils.js'
import {
  withinWaitCondition,
  type CommandFrame,
  type CommandStack
} from './command-stack.js'
import { PAGE_TRANSITION_COMMANDS } from './constants.js'
import { inPageProbesDeadlock } from './mobile.js'
import { marksCommand, readOrderMark } from './order-mark.js'
import type { OrderedReplayHooks } from './ordered-replay.js'
import type { ServiceOptions } from './types.js'

/** A session's row sinks and the test a row opened now belongs to. */
export interface CommandRows {
  capturer: SessionCapturer
  stack: CommandStack
  testUid: string | undefined
  stepUid: string | undefined
}

/** Sends a wait whose frame was just pushed onto `frames` as its running row, so the commands it issues nest under it. */
export function openIfWait(
  rows: CommandRows,
  frame: CommandFrame,
  args: unknown[],
  frames: CommandFrame[]
) {
  const { command } = frame
  if (!isWaitCommand(command)) {
    return
  }
  const id = rows.capturer.openWait({
    command,
    args,
    timestamp: frame.startTimestamp,
    startTime: frame.startTimestamp,
    callSource: frame.callSource,
    testUid: rows.testUid,
    stepUid: rows.stepUid,
    ...(rows.stack.parentId === undefined
      ? {}
      : { parentId: rows.stack.parentId })
  })
  rows.stack.open(frame, id, frames, args)
  // WDIO calls the command with this same array: the condition then runs in the wait's context, so an `expect` it polls nests here.
  if (command === 'waitUntil' && typeof args[0] === 'function') {
    args[0] = withinWaitCondition(args[0] as (...a: unknown[]) => unknown, id)
  }
}

/** Shows a page-changing command in the live dashboard as soon as it starts: it waits on the page, which can take seconds. */
export function openIfPageChange(
  rows: CommandRows,
  mode: ServiceOptions['mode'],
  frame: CommandFrame,
  args: unknown[]
) {
  if (
    !startsBackend(mode) ||
    !PAGE_TRANSITION_COMMANDS.includes(frame.command) ||
    isWaitCommand(frame.command)
  ) {
    return
  }
  frame.rowId = rows.capturer.openCommand({
    command: frame.command,
    args,
    timestamp: frame.startTimestamp,
    startTime: frame.startTimestamp,
    callSource: frame.callSource,
    testUid: rows.testUid,
    stepUid: rows.stepUid
  })
}

/** In an ordered replay, releases what the recording's page saw before this command; when recording order, notes
 *  where a top-level command falls in its page's order. Undefined when neither applies, so the hook stays
 *  synchronous: a hook that settles even a tick later widens the window in which WDIO drops other hooks. */
export function placeInOrder(
  rows: Pick<CommandRows, 'capturer' | 'stack'>,
  replay: OrderedReplayHooks,
  browser: WebdriverIO.Browser | undefined,
  command: string,
  topFrame: CommandFrame | undefined,
  issuedByService: boolean
): Promise<void> | undefined {
  const releasing = !issuedByService && orderedReplay() !== undefined
  const marking =
    browser !== undefined &&
    topFrame !== undefined &&
    recordsOrder() &&
    marksCommand(command) &&
    !inPageProbesDeadlock(browser, rows.capturer.currentContext)
  if (!releasing && !marking) {
    return undefined
  }
  return (async () => {
    if (releasing) {
      await replay.beforeCommand(command, topFrame !== undefined)
    }
    if (marking && topFrame) {
      topFrame.pageSeq = await readOrderMark(browser)
    }
    // What an ordered replay released is its own wait, not the command's: the command starts after it, as in the
    // recorded run, so its row's time and the answers it follows match that run's.
    if (releasing && topFrame) {
      topFrame.startTimestamp = Date.now()
      const rowId = rows.stack.openRowOf(topFrame)
      if (rowId !== undefined) {
        rows.capturer.restartOpenRow(rowId, topFrame.startTimestamp)
      }
    }
  })()
}

/** Pushes the frame of a command that will be a row, opening it when it is a wait; true for a top-level user command. */
export function enterCommand(
  rows: CommandRows,
  mode: ServiceOptions['mode'],
  hook: (...args: never[]) => unknown,
  command: string,
  args: string[],
  issuedByService: boolean
): CommandFrame | undefined {
  // Process-wide, and the capturer's own stack reads still depend on it.
  Error.stackTraceLimit = 20
  const source = specFrameBelow(hook, isUserSpecFile)
  // A matcher's value-read (getText/isExisting) is captured normally like any
  // command; afterAssertion later folds it into the expect.<matcher> row (see
  // coalesceAssertionIntoLastRead), so no suppression window is needed here.
  const parentId = rows.stack.parentId
  const entered = rows.stack.enter(
    command,
    args,
    source ? resolveCallSourceFromFrame(source) : undefined,
    Boolean(source),
    issuedByService
  )
  if (entered) {
    openIfWait(rows, entered.frame, args, entered.frames)
    if (parentId === undefined) {
      openIfPageChange(rows, mode, entered.frame, args)
    }
  }
  return parentId === undefined ? entered?.frame : undefined
}
