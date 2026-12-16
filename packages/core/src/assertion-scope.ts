import { AsyncLocalStorage } from 'node:async_hooks'
import type { AssertEmitters, CapturedAssert } from './assert-patcher.js'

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

export const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as { then?: unknown } | null)?.then === 'function'

/** Only the outermost call records (chai methods call one another); its row takes its time and element when it starts. */
export function runAssertion<T>(
  emitters: () => AssertEmitters,
  run: () => T,
  options: RunOptions = {}
): T {
  if (insideAssertion.getStore()) {
    return run()
  }
  const recorder = emitters()
  const scope: AssertionScope = { checked: false }
  const settle = (error: unknown, threw: boolean) => {
    const soft = threw ? undefined : options.softFailure?.()
    if (threw || soft !== undefined) {
      recorder.failed(threw ? error : soft)
    } else if (!options.onlyIfChecked || scope.checked) {
      recorder.passed()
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
    if (!isThenable(result)) {
      settle(undefined, false)
      return result
    }
    // The caller gets the settled promise, so a failure nobody awaits is still an unhandled rejection.
    const settled = Promise.resolve(result).then(
      (value) => {
        settle(undefined, false)
        return value
      },
      (err: unknown) => {
        settle(err, true)
        throw err
      }
    )
    return (
      result instanceof Promise ? settled : withThen(result, settled)
    ) as T
  })
}

/** chai-as-promised chains on its own thenable assertion (`.fulfilled.and.notify`), so only its promise methods are ours. */
function withThen<T extends object>(thenable: T, settled: Promise<unknown>): T {
  const methods: Record<string | symbol, unknown> = {
    then: settled.then.bind(settled),
    catch: settled.catch.bind(settled),
    finally: settled.finally.bind(settled)
  }
  return new Proxy(thenable, {
    get: (target, prop, receiver) =>
      Object.hasOwn(methods, prop)
        ? methods[prop]
        : Reflect.get(target, prop, receiver)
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
