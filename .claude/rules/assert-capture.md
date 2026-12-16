---
paths:
  - "packages/core/src/{assert-patcher,read-value-locators,assertion-scope,expect-capture}.ts"
  - "packages/service/src/{assert-capture,assertion-tracker,command-selectors,action-snapshot}.ts"
  - "packages/selenium-devtools/src/{assertPatcher,driverPatcher,expect-capture,chai-capture}.ts"
  - "packages/selenium-devtools/src/helpers/element-locators.ts"
  - "packages/selenium-devtools/src/test-management.ts"
  - "packages/service/src/index.ts"
  - "packages/nightwatch-devtools/src/helpers/{assertCapture,assertTarget,browserProxy}.ts"
  - "packages/selenium-devtools-py/src/selenium_devtools/read_value_locators.py"
  - "packages/trace/src/trace-action-events.ts"
---

# Assert capture

How an assertion row finds the element it names, and the error text it shows.

## Rules

- Wire `patchNodeAssert` in all three JS adapters, default-on behind each adapter's `captureAssertions` option; `captureAssertions: false` opts out. Service and Nightwatch skip the wiring when it is false; Selenium patches at import and gates at capture time.
- Record every non-element read as a null producer: service `command-selectors.ts` `isElementCommand` is false for `getTitle`/`getUrl`, and Nightwatch `assertTarget.ts` `commandTargetSelector` allows only element-read commands. Why: a title assertion borrowed the box of an `h1` reading the same text; Nightwatch node:assert rows with a locator went 0/7 to 4/7.
- Pass the raw args to `resolveAssertTargetFromArgs` through `patchNodeAssert`'s `resolveAssertTarget` hook. Why: sanitizing destroys the handle identity the lookup keys on.
- Derive the Nightwatch allowlist from its own per-command list, never from shared `ACTION_MAP`. Why: `ACTION_MAP` says how a command renders (WDIO handle commands carry no selector argument), not whether arg 0 names an element.
- Clear the value registry (`clearReadValues`) at each test or scenario start: service `resetStack`, Selenium `startTest`/`startScenario` (`selenium-devtools/src/test-management.ts`), Nightwatch `resetTestTracking`, Python `pytest_runtest_logstart`. Why: a later `assert.ok(true)` boxed an element an earlier test read `true` from.
- On Nightwatch, also clear when the running `it` (`rowTestUid`) changes, via `scopeReadValuesToRowTest`. Why: the plugin hook fires once per module on the BDD interface, so a `beforeEach` read still carries the previous `it`'s scope.
- Let the first operand with a known producer decide, in core and in Python (`read_value_locators.py`); end the lookup at a subject owned by no element. Why: otherwise the expected value borrows the box of an element that read the same text.
- Name no locator for a node:assert row with no known producer; do not fall back to the last element a locator resolved. Why: that boxed `h2` for `assert.notEqual(await browser.getTitle(), …)`.
- Skip the service's own title probe with `isServiceProbe` (`action-snapshot.ts`, which runs the probe inside an AsyncLocalStorage context both hooks check). Why: the probe's title read sits under the spec frame, so it would log as the user's own `getTitle` row.
- Do not list `getTitle` in `INTERNAL_COMMANDS`, and do not count probes in flight, to hide the probe. Why: tried; both hid the user's own `getTitle` row, and a count hid it while a timed-out probe was still running.
- `describeAssertFailure` (`core/assert-patcher.ts`) rewrites only node's auto-generated AssertionError message, and its stack echo, to `Expected/Received`. Why: node's coloured per-character diff interleaves once any consumer strips ANSI; user messages and errors without actual/expected pass through.
- Give a row for another library's failure (jest's `expect`, chai) an ANSI-stripped copy of the error (`rewriteThrown: false`), and read jest's compared values from `matcherResult`. Why: the runner prints the thrown error, and stripping its colours in place changed jest's own output.
- Leave the thrown error's stack as the library made it unwrapped: remove only the wrapper's own frames (core `expect-capture.ts` `withoutFrames`), never take the stack again. Why: jest prints the code frame of the top frame, and a stack taken again drops the frames a custom matcher's own error started in.
- Record only the outermost assertion call (core `assertion-scope.ts` `runAssertion`, an AsyncLocalStorage), and a chai member only when it reached `Assertion#assert`. Why: chai methods call one another and a custom matcher can call `expect`, each a second row otherwise; a language chain (`.to`) checks nothing.
- Give a jest failure reported without throwing (a snapshot matcher's) only to the matcher call that reported it: tag each error pushed onto `suppressedErrors` with the call running in core `expect-capture.ts`'s `matcherCall` AsyncLocalStorage. Why: taking any error added while a call was pending marked a passing `.resolves` row failed with another matcher's snapshot failure.
- Open chai's callable `assert(value, message)` row in the patched `Assertion#assert`, keyed on the `ssfi` flag being chai's own `assert`. Why: an ES module's `assert` export cannot be replaced, and the methods' wrappers never see the call, so `assert(false)` left no row.
- Hand the caller the promise that records an async assertion's outcome; for a thenable that is not a promise, the object itself with only `then`/`catch`/`finally` replaced (core `assertion-scope.ts` `withThen`). Why: a handler on the caller's own promise made a failure nobody awaited no longer an unhandled rejection, so jest stopped failing on it; and chai-as-promised chains on its own thenable assertion (`.fulfilled.and.notify`), which a plain promise broke.
- In WebdriverIO, wrap both `globalThis.expect` and the `expect` entry of `globalThis._wdioGlobals` with one wrapper (service `captureSpecExpect`). Why: `import { expect } from '@wdio/globals'` reads the registry on every call, so wrapping the global alone left that import unrecorded, and the registry is the only home under `injectGlobals: false`.
- Leave a matcher call whose expect-webdriverio hooks fired to those hooks: `beforeAssertion`/`afterAssertion` call core `claimMatcherCall`, and the jest wrapper records no row for a claimed call. Why: an element matcher already folds into its read's row; deciding by the received value instead misses a jest matcher on an element and a hookless expect-webdriverio matcher such as `toMatchSnapshot`.
- Fold an unclaimed element matcher's row into the trailing matcher read only when that read started at or after the call (`coalesceAssertionIntoLastRead`'s `notBefore`). Why: expect-webdriverio up to 8.1.0 drops its hooks for a matcher given its own options (`{ wait: 0 }`), so the wrapper records it; a read that started earlier belongs to another command.
- Issue no page capture from the WebdriverIO jest wrapper's row; a failure that ends the test gets its screenshot at `afterTest`/`afterStep`, replacing the row already written. Why: the wrapper runs inside the spec's call, so a `takeScreenshot` issued there has the spec frame on its stack and becomes a command row, and its hooks can drop a concurrent user command's.
- Keep assertion rows out of Selenium's retry folding (`captureOrReplaceCommand.ts`) and out of the WebdriverIO service's (`SessionCapturer.captureExpectCommand`). Why: a matcher's args leave out the value it checked, so the same assertion in a loop folded into one row.
- Patch chai synchronously through `require`, from the working directory at load and from each spec file's directory. Why: an asynchronous `import` raced the first test's assertions; `require` of an ES module returns the instance `import` does.
- Do not extend `after.point` to assert rows. Why: `resolveActionPoint` (`trace/src/trace-action-events.ts`) gates on the Element class and `POINTABLE_METHODS`, so a point would draw a click marker an assertion never earned.
- Do not share one registry between WDIO's last-selector and Selenium's `WeakMap` (`helpers/element-locators.ts`). Why: WDIO's hook sees a serialized handle with an id string, while Selenium has the live object and no readable id.

## Accepted residuals (not regressions)

- **Unverified, no test:** service `command-selectors.ts` keeps one mutable last-selector, so `const a = await $('#a'); const b = await $('#b'); await a.click()` stamps `#b`, and the value registry gets that wrong selector too. Selenium's WeakMap has `selenium-devtools/tests/element-locators.test.ts`.
- Boolean reads are weakly discriminating: a value collision with no intervening producer can mis-attribute.
- Nightwatch's `element()`/`.find()` API and its ignored commands (`execute`, `executeAsync`, `perform`) are never wrapped, so their values neither claim nor clear.
- Selenium wraps jest's global `expect` only: a spec that imports `expect` from `@jest/globals` keeps an unwrapped one. WebdriverIO wraps the global and the `@wdio/globals` one: a spec that imports `expect` from `expect-webdriverio` or `expect` keeps an unwrapped one, whose failure still gets a row from the test's error (`plainMatcherFailureToCommandLog`) and whose pass gets none. `expect.soft` on a plain value is not recorded. A chai plugin registered after the adapter loads (a spec's own `chai.use`) is not wrapped either. Nightwatch's own `expect` API is not wrapped.
