import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import logger from '@wdio/logger'
import { assertionEmitters, errorMessage } from '@wdio/devtools-core'
import { resolveAssertTarget } from './assertPatcher.js'
import {
  markAssertionChecked,
  runAssertion,
  stackWithout,
  type AssertionSink
} from './assertion-scope.js'

const log = logger('@wdio/selenium-devtools:chai-capture')

type Fn = (this: unknown, ...args: unknown[]) => unknown
type Overwrite = (original: Fn) => Fn

/** The part of chai's public plugin API this uses; the same in chai 4, 5 and 6. */
export interface ChaiLike {
  Assertion: {
    prototype: Record<string, unknown> & {
      __methods?: Record<string, unknown>
    }
  }
  assert?: Record<string, unknown>
  util: {
    flag: (assertion: unknown, key: string) => unknown
    overwriteMethod: (ctx: object, name: string, fn: Overwrite) => void
    overwriteProperty: (ctx: object, name: string, fn: Overwrite) => void
    overwriteChainableMethod: (
      ctx: object,
      name: string,
      method: Overwrite,
      chaining: Overwrite
    ) => void
  }
}

const PATCHED = Symbol.for('@wdio/selenium-devtools/chai-captured')

// chai's own members, language chains and flag-only properties check nothing.
const NOT_ASSERTIONS = new Set([
  'constructor',
  'assert',
  '_obj',
  '__flags',
  '__methods',
  ...['to', 'be', 'been', 'is', 'that', 'which', 'and', 'has', 'have'],
  ...['with', 'at', 'of', 'same', 'but', 'does', 'still', 'also'],
  ...['not', 'deep', 'nested', 'own', 'ordered', 'any', 'all', 'itself']
])

const OWN_FILE = fileURLToPath(import.meta.url)

const tried = new Set<string>()

/** Synchronous, so the first assertion is already wrapped: `require` of an ES module returns the instance `import` does. */
export function captureChaiFrom(dir: string, sink: AssertionSink): boolean {
  let resolved: string
  let chai: ChaiLike | undefined
  try {
    const requireFrom = createRequire(path.join(path.resolve(dir), 'noop.js'))
    resolved = requireFrom.resolve('chai')
    if (tried.has(resolved)) {
      return true
    }
    tried.add(resolved)
    const mod = requireFrom(resolved) as Partial<ChaiLike> & {
      default?: ChaiLike
    }
    chai = (mod.Assertion ? mod : mod.default) as ChaiLike | undefined
  } catch (err) {
    log.debug(`no chai to capture from ${dir}: ${errorMessage(err)}`)
    return false
  }
  return chai ? patchChai(chai, sink, packageDir(resolved)) : false
}

/** The directory of the package that owns `file`, so frames in any of its files are recognised. */
function packageDir(file: string): string {
  const marker = `${path.sep}node_modules${path.sep}chai${path.sep}`
  const at = file.lastIndexOf(marker)
  return at === -1 ? path.dirname(file) : file.slice(0, at + marker.length)
}

/** Wraps one chai instance in place; false when it does not look like chai. */
export function patchChai(
  chai: ChaiLike,
  sink: AssertionSink,
  chaiDir: string
): boolean {
  const proto = chai.Assertion?.prototype
  if (!proto || typeof chai.util?.overwriteMethod !== 'function') {
    return false
  }
  // The marker is ours, so it is not on chai's type.
  const marked = chai.Assertion as unknown as Record<symbol, unknown>
  if (marked[PATCHED]) {
    return true
  }
  marked[PATCHED] = true
  // An ES module's frames name a file URL (`%20` for a space, forward slashes on Windows), a CommonJS one a path.
  const skip = [chaiDir, pathToFileURL(chaiDir).href, OWN_FILE, import.meta.url]
  markChecks(chai, sink, skip)
  wrapMembers(chai, sink, skip)
  wrapAssertInterface(chai.assert, sink, skip)
  log.info('✓ chai assertions are captured')
  return true
}

/** Every chai check goes through `Assertion#assert`, a call to `assert(value, message)` itself too. */
function markChecks(chai: ChaiLike, sink: AssertionSink, skip: string[]) {
  const proto = chai.Assertion.prototype
  const check = proto.assert as Fn
  // A spec's `import { assert } from 'chai'` binds chai's own function, which no wrapper can replace, so its row opens here.
  const callable = chai.assert
  proto.assert = function (this: unknown, ...args: unknown[]) {
    markAssertionChecked()
    if (
      typeof callable !== 'function' ||
      chai.util.flag(this, 'ssfi') !== callable ||
      !sink.isActive()
    ) {
      return check.apply(this, args)
    }
    const [value, message] = args
    const callerStack = stackWithout(new Error().stack, skip)
    return runAssertion(
      () =>
        assertionEmitters(
          {
            command: 'assert',
            args: message === undefined ? [value] : [value, message],
            callerStack,
            rewriteThrown: false
          },
          sink.record,
          resolveAssertTarget
        ),
      () => check.apply(this, args)
    )
  }
}

/** The BDD members (`equal`, `include`, `true`), which `expect(x)` and `x.should` both reach. */
function wrapMembers(chai: ChaiLike, sink: AssertionSink, skip: string[]) {
  const { util } = chai
  const proto = chai.Assertion.prototype
  const chainable = proto.__methods ?? {}
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (NOT_ASSERTIONS.has(name)) {
      continue
    }
    const member = (original: Fn): Fn =>
      function (this: unknown, ...args: unknown[]) {
        if (!sink.isActive()) {
          return original.apply(this, args)
        }
        const callerStack = stackWithout(new Error().stack, skip)
        const negated = util.flag(this, 'negate') === true
        return runAssertion(
          () =>
            assertionEmitters(
              {
                command: `expect.${negated ? 'not.' : ''}${name}`,
                args,
                callerStack,
                targetArgs: [util.flag(this, 'object'), ...args],
                rewriteThrown: false
              },
              sink.record,
              resolveAssertTarget
            ),
          () => original.apply(this, args),
          { onlyIfChecked: true }
        )
      }
    const descriptor = Object.getOwnPropertyDescriptor(proto, name)
    if (name in chainable) {
      util.overwriteChainableMethod(proto, name, member, (original) => original)
    } else if (typeof descriptor?.get === 'function') {
      util.overwriteProperty(proto, name, member)
    } else if (typeof descriptor?.value === 'function') {
      util.overwriteMethod(proto, name, member)
    }
  }
}

/** The TDD interface: `assert.equal(actual, expected)` is one row, as a node:assert call is. */
function wrapAssertInterface(
  assert: ChaiLike['assert'],
  sink: AssertionSink,
  skip: string[]
) {
  for (const name of Object.keys(assert ?? {})) {
    const original = assert![name]
    if (typeof original !== 'function') {
      continue
    }
    assert![name] = function (this: unknown, ...args: unknown[]) {
      if (!sink.isActive()) {
        return (original as Fn).apply(this, args)
      }
      const callerStack = stackWithout(new Error().stack, skip)
      return runAssertion(
        () =>
          assertionEmitters(
            {
              command: `assert.${name}`,
              args,
              callerStack,
              rewriteThrown: false
            },
            sink.record,
            resolveAssertTarget
          ),
        () => (original as Fn).apply(this, args)
      )
    }
  }
}
