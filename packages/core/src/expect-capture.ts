import { AsyncLocalStorage } from 'node:async_hooks'
import { assertionEmitters, type AssertEmitters } from './assert-patcher.js'
import { runAssertion, type AssertionSink } from './assertion-scope.js'

/** jest's `expect`, which expect-webdriverio's `expect` also is. */
export type ExpectFn = ((...args: unknown[]) => unknown) & {
  getState?: () => { suppressedErrors?: unknown[] }
}

/** Names the element an assertion was about, from its raw args; each adapter has its own lookup. */
export type AssertTargetResolver = (args: unknown[]) => string | undefined

const WRAPPED = Symbol.for('@wdio/devtools-core/expect-captured')

// Kept on the row's command (`expect.resolves.not.toBe`), so a negated row never reads as its opposite.
const MODIFIERS = new Set(['not', 'resolves', 'rejects'])

// jest's naming, which `expect.extend` matchers follow too.
const isMatcherName = (name: string) => /^to[A-Z]/.test(name)

/** jest's `expect` has `getState`; chai's and Jasmine's do not. */
export function isJestExpect(value: unknown): value is ExpectFn {
  return (
    typeof value === 'function' &&
    typeof (value as ExpectFn).getState === 'function'
  )
}

/** `value` with each matcher call recorded when it is jest's `expect` not yet wrapped, else `value` itself. */
export function captureExpect<T>(
  value: T,
  sink: AssertionSink,
  resolveAssertTarget?: AssertTargetResolver
): T {
  if (!isJestExpect(value) || WRAPPED in value) {
    return value
  }
  return wrapExpect(value, sink, resolveAssertTarget) as T
}

/** Each matcher call on the global `expect` becomes a row; one a spec imports (`@jest/globals`) is its own and stays unwrapped. */
export function captureGlobalExpect(
  sink: AssertionSink,
  resolveAssertTarget?: AssertTargetResolver
): boolean {
  // The runner's globals are not on globalThis's type.
  const g = globalThis as unknown as { expect?: unknown }
  if (!isJestExpect(g.expect)) {
    return false
  }
  g.expect = captureExpect(g.expect, sink, resolveAssertTarget)
  return true
}

export function wrapExpect(
  expectFn: ExpectFn,
  sink: AssertionSink,
  resolveAssertTarget?: AssertTargetResolver
): ExpectFn {
  return new Proxy(expectFn, {
    apply: function expectCalled(target, thisArg, args: unknown[]) {
      const matchers = Reflect.apply(target, thisArg, args)
      if (!sink.isActive()) {
        return matchers
      }
      // jest keeps an error made here for a `.resolves` on a promise that rejects.
      noteExpectFrame(expectCalled)
      return wrapMatchers(matchers, [], {
        actual: args[0],
        expectFn: target,
        sink,
        resolveAssertTarget
      })
    },
    get(target, prop, receiver) {
      return prop === WRAPPED ? true : Reflect.get(target, prop, receiver)
    },
    has(target, prop) {
      return prop === WRAPPED || Reflect.has(target, prop)
    }
  })
}

/** What one `expect(actual)` call's matchers share. */
interface MatcherContext {
  actual: unknown
  expectFn: ExpectFn
  sink: AssertionSink
  resolveAssertTarget?: AssertTargetResolver
}

function wrapMatchers(
  matchers: unknown,
  modifiers: readonly string[],
  context: MatcherContext
): unknown {
  if (
    matchers === null ||
    (typeof matchers !== 'object' && typeof matchers !== 'function')
  ) {
    return matchers
  }
  return new Proxy(matchers, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop)
      if (typeof prop !== 'string') {
        return value
      }
      if (MODIFIERS.has(prop)) {
        return wrapMatchers(value, [...modifiers, prop], context)
      }
      if (typeof value !== 'function' || !isMatcherName(prop)) {
        return value
      }
      return captureMatcher(
        value as Matcher,
        target,
        ['expect', ...modifiers, prop].join('.'),
        context
      )
    }
  })
}

type Matcher = (...args: unknown[]) => unknown

function captureMatcher(
  matcher: Matcher,
  target: object,
  command: string,
  { actual, expectFn, sink, resolveAssertTarget }: MatcherContext
) {
  return function capturedMatcher(this: unknown, ...args: unknown[]) {
    const callerStack = new Error().stack
    tagSoftFailures(expectFn)
    // A matcher that a custom matcher calls reports for the user's call.
    const call = matcherCall.getStore() ?? { claimed: false }
    return matcherCall.run(call, () =>
      runAssertion(
        () =>
          unlessClaimed(
            call,
            assertionEmitters(
              {
                command,
                args,
                callerStack,
                targetArgs: [actual, ...args],
                rewriteThrown: false
              },
              sink.record,
              resolveAssertTarget
            )
          ),
        () => callMatcher(matcher, target, args, capturedMatcher),
        {
          softFailure: () =>
            suppressedErrors(expectFn).find(
              (err) => softFailureCall.get(err as object) === call
            )
        }
      )
    )
  }
}

/** Calls the matcher; the error it throws or rejects with has the wrapper's frames removed, as jest made it unwrapped. */
function callMatcher(
  matcher: Matcher,
  target: object,
  args: unknown[],
  calledByUser: Matcher
): unknown {
  let result: unknown
  try {
    result = Reflect.apply(matcher, target, args)
  } catch (err) {
    throw withoutFrames(err, framesAbove(calledByUser))
  }
  if (typeof (result as { then?: unknown } | null)?.then !== 'function') {
    return result
  }
  // Read now: once the promise settles, the wrapper's frames are gone.
  const frames = framesAbove(calledByUser)
  return (result as Promise<unknown>).catch((err: unknown) => {
    throw withoutFrames(err, frames)
  })
}

type EntryPoint = (...args: never[]) => unknown

// `expect()`'s own frame: the same on every call, so it is read once.
let expectFrames: Set<string> | undefined
function noteExpectFrame(expectCalled: EntryPoint) {
  expectFrames ??= framesAbove(expectCalled)
}

/** The frames between the user's call into `calledByUser` and the caller of this, with `expect()`'s, as `frameKey`s. */
function framesAbove(calledByUser: EntryPoint): Set<string> {
  const fromUser: { stack?: string } = {}
  Error.captureStackTrace(fromUser, calledByUser)
  const userFrames = new Set(frameLines(fromUser.stack).map(frameKey))
  const frames = new Set(expectFrames)
  for (const key of frameLines(new Error().stack).map(frameKey)) {
    if (!userFrames.has(key)) {
      frames.add(key)
    }
  }
  return frames
}

/** Removes the first run of `frames`; a frame further down that looks the same is the runner's. */
function withoutFrames<T>(error: T, frames: Set<string>): T {
  if (!(error instanceof Error) || !error.stack) {
    return error
  }
  const lines = error.stack.split('\n')
  const first = lines.findIndex((line) => frames.has(frameKey(line)))
  if (first === -1) {
    return error
  }
  let end = first
  while (end < lines.length && frames.has(frameKey(lines[end]))) {
    end++
  }
  error.stack = [...lines.slice(0, first), ...lines.slice(end)].join('\n')
  return error
}

const frameLines = (stack: string | undefined) =>
  (stack ?? '').split('\n').filter((line) => /^\s+at /.test(line))

// Without line and column, so the same function at another call position is the same frame.
const frameKey = (line: string) => line.trim().replace(/:\d+:\d+\)?$/, '')

/** One user matcher call, shared with the matchers a custom matcher calls. */
interface MatcherCall {
  /** Another recorder owns the row (expect-webdriverio's assertion hooks fired). */
  claimed: boolean
}

// The user's matcher call running; jest's `.resolves` reports from a callback that keeps it.
const matcherCall = new AsyncLocalStorage<MatcherCall>()
const softFailureCall = new WeakMap<object, MatcherCall>()

/** The user matcher call the current code runs in, if any: a command a matcher issues runs inside it, so its row can name the call. */
export function runningMatcherCall(): object | undefined {
  return matcherCall.getStore()
}

/**
 * Leaves the running matcher call's row to the caller, which records it another
 * way: expect-webdriverio fires its assertion hooks inside the matcher, so the
 * WebdriverIO service claims the call from its hook. No-op outside a wrapped call.
 */
export function claimMatcherCall(): void {
  const call = matcherCall.getStore()
  if (call) {
    call.claimed = true
  }
}

// Read when the call settles, after any hook inside the matcher has run.
function unlessClaimed(
  call: MatcherCall,
  emit: AssertEmitters
): AssertEmitters {
  return {
    passed: () => {
      if (!call.claimed) {
        emit.passed()
      }
    },
    failed: (err) => {
      if (!call.claimed) {
        emit.failed(err)
      }
    }
  }
}
const taggedLists = new WeakSet<unknown[]>()

/** Tags each failure jest keeps without throwing with the call that reported it, so a pending call never takes another's. */
function tagSoftFailures(expectFn: ExpectFn) {
  const errors = suppressedErrors(expectFn)
  if (taggedLists.has(errors)) {
    return
  }
  taggedLists.add(errors)
  // An own `push` that is not enumerable, so jest reading the list sees no difference.
  Object.defineProperty(errors, 'push', {
    configurable: true,
    writable: true,
    value: function push(this: unknown[], ...items: unknown[]) {
      const call = matcherCall.getStore()
      for (const item of items) {
        if (call && typeof item === 'object' && item !== null) {
          softFailureCall.set(item, call)
        }
      }
      return Array.prototype.push.apply(this, items)
    }
  })
}

function suppressedErrors(expectFn: ExpectFn): unknown[] {
  try {
    return expectFn.getState?.().suppressedErrors ?? []
  } catch {
    // Best effort: without jest's state only a failure that throws is seen.
    return []
  }
}
