import { AsyncLocalStorage } from 'node:async_hooks'
import type { AssertEmitters, CapturedAssert } from '@wdio/devtools-core'

/** Where the wrappers around jest's `expect` and chai send a finished assertion. */
export interface AssertionSink {
  record: (cmd: CapturedAssert) => void
  /** Read on every call: false runs the library as if unwrapped and records nothing. */
  isActive: () => boolean
}

interface AssertionScope {
  // A chai language chain (`.to`, `.be`) never checks anything, so it records no row.
  checked: boolean
}

const insideAssertion = new AsyncLocalStorage<AssertionScope>()

interface RunOptions {
  onlyIfChecked?: boolean
  /** jest's snapshot matchers report a failure without throwing. */
  softFailure?: () => unknown
}

export function markAssertionChecked(): void {
  const scope = insideAssertion.getStore()
  if (scope) {
    scope.checked = true
  }
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as { then?: unknown } | null)?.then === 'function'

/** Only the outermost call records (chai methods call one another); a thenable is watched, not replaced, as chai-as-promised chains on it. */
export function runAssertion<T>(
  emitters: () => AssertEmitters,
  run: () => T,
  options: RunOptions = {}
): T {
  if (insideAssertion.getStore()) {
    return run()
  }
  const scope: AssertionScope = { checked: false }
  const settle = (error: unknown, threw: boolean) => {
    const soft = threw ? undefined : options.softFailure?.()
    if (threw || soft !== undefined) {
      emitters().failed(threw ? error : soft)
    } else if (!options.onlyIfChecked || scope.checked) {
      emitters().passed()
    }
  }
  return insideAssertion.run(scope, () => {
    let result: T
    try {
      result = run()
    } catch (err) {
      settle(err, true)
      throw err
    }
    if (isThenable(result)) {
      // Both outcomes are handled here, so this branch never leaves a rejection unhandled; the caller's still can.
      Promise.resolve(result).then(
        () => settle(undefined, false),
        (err: unknown) => settle(err, true)
      )
    } else {
      settle(undefined, false)
    }
    return result
  })
}

/** Drops the library's and native frames after the first, so frames[1] is the user's call that core's user-code check reads. */
export function stackWithout(
  stack: string | undefined,
  dirs: readonly string[]
): string | undefined {
  if (!stack) {
    return stack
  }
  const [header, first, ...rest] = stack.split('\n')
  const kept = rest.filter(
    (line) =>
      !line.includes('(<anonymous>)') && !dirs.some((dir) => line.includes(dir))
  )
  return [header, first, ...kept].join('\n')
}
