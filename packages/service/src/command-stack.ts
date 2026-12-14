import { AsyncLocalStorage } from 'node:async_hooks'
import { mapCommandToAction, withTimeout } from '@wdio/devtools-core'
import type { PageSeq } from '@wdio/devtools-shared'

import { INTERNAL_COMMANDS } from './constants.js'

export type CommandFrame = {
  command: string
  callSource?: string
  startTimestamp: number
  /** The running row sent when it started, which its finished row replaces. */
  rowId?: number
  /** With `recordOrder`: where the command started in its page's event order. */
  pageSeq?: PageSeq
  /** Attempts of this same command still running inside it: WDIO 9 and 10.0's element wrapper fires hooks per attempt. */
  attempts?: number
  /** The spec's arguments, as an attempt's hook saw them: the wrapper's own hook fires with none. */
  attemptArgs?: unknown[]
}

/** Where a captured row sits: `id` is the wait it closes, `parentId` the wait that issued it. */
export interface CommandNesting {
  id?: number
  parentId?: number
}

interface OpenWait {
  id: number
  command: string
  /** The arguments its first hook saw: none for an element command, whose second hook WDIO fires from inside. */
  args: readonly unknown[]
  /** The wait's own frame, on the level it was issued from. */
  frame: CommandFrame
  parentFrames: CommandFrame[]
  /** The command this wait issued that is still running; anything below it is that command's own work. */
  frames: CommandFrame[]
  issuedAny: boolean
  /** An element wait's own `waitUntil` is running: what it issues are the wait's polls. */
  polling: boolean
}

/** An element wait polls through its own `waitUntil`; that loop and what the wait does around it are its implementation. */
const isElementWait = (command: string) =>
  mapCommandToAction(command)?.class === 'Element'

/** The errors WDIO 9 and 10.0's element wrapper retries the command on, after finding the element again. */
const isRetriedError = (error: Error) =>
  error.name === 'stale element reference' ||
  error.name === 'element not interactable' ||
  /stale element|no longer attached to the DOM/i.test(error.message)

/** Ends a hook on `frame`, true when that closes its row; only a retried attempt waits for the wrapper's own hook. */
function endHook(frame: CommandFrame, error: Error | undefined): boolean {
  if (!frame.attempts) {
    return true
  }
  frame.attempts -= 1
  return !error || !isRetriedError(error)
}

/** Marks the commands the service issues from its own hooks (screenshots, drains, injection): WDIO runs a command's
 *  hooks inside the async context that issued it, so they are told apart from the commands a wait issued. */
const serviceWork = new AsyncLocalStorage<true>()

export function runAsServiceWork<T>(work: () => Promise<T>): Promise<T> {
  return serviceWork.run(true, work)
}

export function isServiceWork(): boolean {
  return serviceWork.getStore() === true
}

/** The row id of the `waitUntil` whose condition is running: WDIO's timer polls the condition from timers it set, which keep this context. */
const waitCondition = new AsyncLocalStorage<number>()

/** The condition, run each time inside the context of the wait with row id `waitId`. */
export function withinWaitCondition<A extends unknown[], R>(
  condition: (...args: A) => R,
  waitId: number
): (...args: A) => R {
  const scoped = function (this: unknown, ...args: A): R {
    return waitCondition.run(waitId, () => condition.apply(this, args))
  }
  // The row's args hold this wrapper (WDIO runs the same array), and its title prints the condition's source.
  scoped.toString = () => condition.toString()
  return scoped
}

/** The row id of the wait whose condition the current code runs in, if any. */
export function waitConditionId(): number | undefined {
  return waitCondition.getStore()
}

const noop = () => {}

/** The service's own command hooks still running: one outliving its test holds WDIO's hook flag into the next test's first command. */
export class HooksInFlight {
  #running = new Set<Promise<void>>()

  /** Returns `hook` itself, so WDIO awaits exactly what it did before; only an observer is attached. */
  track<T>(hook: Promise<T>): Promise<T> {
    const done = hook.then(noop, noop)
    this.#running.add(done)
    void done.then(() => this.#running.delete(done))
    return hook
  }

  /** True once every tracked hook settled within `ms`; a wedged driver must not hold the test's end. */
  async settled(ms: number): Promise<boolean> {
    const settled = await withTimeout(
      this.#drain().then(() => true),
      ms,
      false
    )
    if (!settled) {
      // A hook that never settles would otherwise cost every later test end the full ceiling again.
      this.#running.clear()
    }
    return settled
  }

  async #drain(): Promise<void> {
    while (this.#running.size > 0) {
      await Promise.all(this.#running)
    }
  }
}

/** The commands that become rows: the spec's top-of-stack command, and inside a wait each command the wait issued directly. */
export class CommandStack {
  #topLevel: CommandFrame[] = []
  #waits: OpenWait[] = []

  /** The id of the innermost open wait. */
  get parentId(): number | undefined {
    return this.#waits.at(-1)?.id
  }

  /** The frame a starting command opens, when it will be a row, and the level it was pushed onto. */
  enter(
    command: string,
    args: readonly unknown[],
    callSource: string | undefined,
    fromUserCode: boolean,
    issuedByService: boolean
  ): { frame: CommandFrame; frames: CommandFrame[] } | undefined {
    const wait = this.#waits.at(-1)
    if (wait && issuedByService) {
      return undefined
    }
    if (wait && command === 'waitUntil' && isElementWait(wait.command)) {
      wait.polling = true
      return undefined
    }
    const frames = wait ? wait.frames : this.#topLevel
    const open = frames.at(-1)
    if (open?.command === command && !issuedByService) {
      open.attempts = (open.attempts ?? 0) + 1
      if (args.length > 0) {
        open.attemptArgs = [...args]
      }
      return undefined
    }
    if (
      frames.length > 0 ||
      INTERNAL_COMMANDS.includes(command) ||
      (wait ? !this.#issuedBy(wait, command, args) : !fromUserCode)
    ) {
      return undefined
    }
    if (wait) {
      wait.issuedAny = true
    }
    const frame = { command, callSource, startTimestamp: Date.now() }
    frames.push(frame)
    return { frame, frames }
  }

  #issuedBy(
    wait: OpenWait,
    command: string,
    args: readonly unknown[]
  ): boolean {
    if (isElementWait(wait.command)) {
      return wait.polling
    }
    // WDIO's element wrapper fires the first hook with no arguments and the second, inside it, with the spec's.
    return !(
      command === wait.command &&
      !wait.issuedAny &&
      wait.args.length === 0 &&
      args.length > 0
    )
  }

  /** The running row a frame opened when it started: a page-changing command's, or a wait's. */
  openRowOf(frame: CommandFrame): number | undefined {
    return frame.rowId ?? this.#waits.find((wait) => wait.frame === frame)?.id
  }

  /** Opens a wait whose frame `enter` just pushed onto `frames`. */
  open(
    frame: CommandFrame,
    id: number,
    frames: CommandFrame[],
    args: readonly unknown[]
  ): void {
    this.#waits.push({
      id,
      command: frame.command,
      args,
      frame,
      parentFrames: frames,
      frames: [],
      issuedAny: false,
      polling: false
    })
  }

  /** The row a finished command settles: a top-level command, a command an open wait issued, or the wait itself. */
  settle(
    command: string,
    issuedByService: boolean,
    error?: Error
  ): { frame: CommandFrame; nesting: CommandNesting } | undefined {
    const wait = this.#waits.at(-1)
    if (!wait) {
      const frame = this.#topLevel.at(-1)
      if (
        frame?.command !== command ||
        (!issuedByService && !endHook(frame, error))
      ) {
        return undefined
      }
      this.#topLevel.pop()
      return {
        frame,
        nesting: frame.rowId === undefined ? {} : { id: frame.rowId }
      }
    }
    if (issuedByService) {
      return undefined
    }
    if (command === 'waitUntil' && isElementWait(wait.command)) {
      wait.polling = false
      return undefined
    }
    const issued = wait.frames.at(-1)
    if (issued?.command === command) {
      if (!endHook(issued, error)) {
        return undefined
      }
      wait.frames.pop()
      return { frame: issued, nesting: { parentId: wait.id } }
    }
    if (command !== wait.command) {
      return undefined
    }
    this.#waits.pop()
    if (wait.parentFrames.at(-1) === wait.frame) {
      wait.parentFrames.pop()
    }
    return {
      frame: wait.frame,
      nesting: { id: wait.id, parentId: this.parentId }
    }
  }

  /**
   * The running rows still open, innermost wait first, then a page command still loading, forgetting every frame: WDIO
   * skips a wait's afterCommand when its timer fires while another hook runs, and a page load can outlast its test.
   */
  takeOpenRows(): number[] {
    const waits = this.#waits.map((wait) => wait.id).reverse()
    const pageCommands = this.#topLevel.flatMap((frame) =>
      frame.rowId === undefined ? [] : [frame.rowId]
    )
    this.reset()
    return [...waits, ...pageCommands]
  }

  reset(): void {
    this.#topLevel = []
    this.#waits = []
  }
}
