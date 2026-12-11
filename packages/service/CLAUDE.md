# packages/service — design notes and known debt

WebdriverIO service plugin (`packages/service/src`): WDIO hook binding, the command stack, and expect-webdriverio folding.

## Design notes

### One DOM snapshot per action, taken before it

In trace mode the per-action snapshot is captured in `beforeCommand`, stamped at the previous action's end, so every row resolves to a state the driver was idle for. `afterCommand` captures nothing. The last action's snapshot is supplied by `#finalizePerScenario`. In a cucumber scenario it runs in `afterStep` at the scenario's last step or a failed one, because cucumber runs the user's `After` hooks before the service's `afterScenario`, and a hook that ends or reloads the session leaves a blank page. It is skipped whenever the browser's session is no longer the one the last action ran on (a hook's `reloadSession`), at test end and at worker end alike; a test that reloads and carries on is captured on its new session.

`settleAfterLastAction` is gated, not timed. It waits for `document.readyState === 'complete'` only when the last action navigated to a document the session had not seen (`SessionCapturer.replacedDocumentInLastDrain`). Otherwise it returns at once. Native pauses 250 ms instead.
Don't add an eager post-action capture, a `readyState` poll without that gate, or a document tag: the outgoing document already reports `complete` right after a click, so an ungated poll captures the page the test just left.
Accepted residual: a navigation that has not committed when the anchor is read still reads as "no navigation".

### Plain-value `expect` rows

- `assert-capture.ts` `captureSpecExpect` wraps the `expect` a spec reaches with core's `captureExpect`: `globalThis.expect` and the `expect` entry of `globalThis._wdioGlobals`, which `import { expect } from '@wdio/globals'` reads on every call. Wrapping `globalThis.expect` alone misses that import, and under `injectGlobals: false` the registry is the only home. It runs in `before()` and again at each test or scenario start.
- An element, browser or mock matcher fires expect-webdriverio's hooks inside the matcher call, and `beforeAssertion`/`afterAssertion` call core `claimMatcherCall`, so the wrapper writes no second row for it. Telling the two apart by the received value instead misses a jest matcher on an element (`expect(el).toBeDefined()`) and a hookless expect-webdriverio matcher (`toMatchSnapshot`).
- The row is written when the matcher settles (`AssertionTracker.recordPlainMatcher`, `SessionCapturer.captureExpectCommand`, never folded as a retry) and carries no screenshot: a capture issued from inside the spec's call has the spec frame on its stack and would become a command row. The failure that ends a test gets its screenshot and trace snapshot at `afterTest`/`afterStep`, sent as a replacement of the same row, unless a hook replaced the session.
- `plainMatcherFailureToCommandLog` stays for a failing matcher the wrapper did not see: an `expect` a spec imports from `expect-webdriverio` or `expect` directly. A passing one of those has no row. Jasmine's hybrid `expect` is not jest's and is not wrapped; its plain-value matchers are Jasmine's own.

### Command hooks and wait rows

- Hook methods are deliberately not `async`: `beforeCommand` pushes the command's frame synchronously, before any await, and returns the `HooksInFlight`-tracked promise. WDIO's skip-hooks-while-in-a-hook flag is no longer the reason: since WDIO 10 a Node worker scopes it to the hook's async context (`setCommandHookStore(new AsyncLocalStorage())` in webdriverio's node entry), so a concurrent user command keeps its hooks.
- `command-stack.ts` `CommandStack` opens a level under a wait; its direct children become rows with `parentId`. `wait-rows.ts` `WaitRows` moves a completed wait to the end of `commandsLog`, which keeps the log in completion order.
- An element wait's first hook fires with no arguments, before the wait has issued anything. It is skipped by argument, not by stack.
- Commands the service issues from its own hooks are told apart by `AsyncLocalStorage` (`runAsServiceWork`), not by stack, because a wait's polls carry no spec frame.

## Known debt

- **The per-test `screenshot` and `video` options live on WDIO `ServiceOptions` only.** Putting them on `BaseDevToolsOptions` made them appear available in Selenium and Nightwatch and broke those adapters' `Required<>` option types.
  The policy types and capture/slice logic (`core/screenshot-artifact.ts`, `core/video-slice.ts`) are shared, and Selenium and Nightwatch wire them on their own options. Gated to `traceGranularity:'test'`. Non-Chrome polling floods `@wdio/allure-reporter`: pair it with `disableWebdriverStepsReporting`.
- **expect-webdriverio matchers fold into the value read.** `beforeAssertion` arms a depth-counted pending matcher; `afterAssertion` coalesces the synthesized `expect.<matcher>` row into the read's row, replaced by timestamp, because a top-level read carries no `id`. A matcher that hard-throws is synthesized at `afterTest`/`afterStep` from the throwing read.
  Don't fold a matcher into a read that a wait issued.
  Where: `src/assert-capture.ts` `MATCHER_READ_COMMANDS`, a hand-maintained allowlist. Why unfixed: an unlisted read stays visible beside the `expect.*` row. A synthesized row carries the read's error (`Can't call getText on …`), not an assertion message. Plain jest `expect(x).toBe(y)` fires no hooks, so its row comes from core's jest `expect` wrapper (see below).

## File size

Caps are eslint `warn`, not a CI gate.

- `packages/service/src/index.ts` keeps test- and worker-level state and delegates per-session work to `SessionRecorder` (`session-recorder.ts`, 498 logic lines). The recorder composes `ActionFrames` (`action-frames.ts`), `command-rows.ts`, `session-start.ts` and `test-artifacts.ts`.- `packages/service/src/session.ts` is over the cap (673 lines by eslint's max-lines, 173 over 500).

## Test coverage gaps

- `packages/service/src/screencast.ts`: CDP fast-path branches need a real Chrome to exercise.
