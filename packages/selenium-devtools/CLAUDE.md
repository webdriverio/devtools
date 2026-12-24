# packages/selenium-devtools — design notes and known debt

Selenium adapter (`packages/selenium-devtools/src`): selenium-webdriver patching, the NetworkInspector wiring and the JS test-runner hooks.

## Known debt

- **A `wait()` poll is the user's one call, not a row per tick.** The patched `wait()` runs its condition inside an `AsyncLocalStorage` (`wait-tracking.ts` `waitPoll`), which stamps `CapturedCommand.waitScope` on its own polls. `captureOrReplaceCommand` folds a poll only into the row an earlier poll of the same scope made for the same call.
  - Key polls by the nth same call within one condition evaluation (`waitPollOf`), not by command and args: a condition reading `a.getText()` and `b.getText()` otherwise folds the second read over the first.
  - Don't let a wait's rows enter the ordinary retry tracker: a retry would then overwrite the wrong row.
  - Captures run one at a time per capturer, because the driver patcher does not await `onCommand`. Accepted: a library that polls from its own timer shows a row per poll.
- **Live mode: a row's screenshot goes over BiDi beside the test (`row-shots.ts`), and is dropped rather than shown for the wrong page.** One is started only once the test pauses for 20 ms, because the browser runs the next command slower while it takes one. A command that can change the page drops the shots not taken yet, or its row would show the page after it; the ones kept, and waited for, are a page load's (every page needs a picture) and those of a command that took 250 ms or longer, whose own time hides the wait. So a click followed at once by another action has no picture of its own. A test's end and the quit take the shots still due; `holdPageChanges` wraps `WebDriver.execute` for that, once live shots start, and finds them by session because awaiting `build()` returns another driver object. No shot is asked for while a dialog is open, since it would be answered only after the dialog closes. Without BiDi, on Appium and on Chrome 156/157 every row takes the classic call, which holds the test up.
- **The patched `wait()` emits its running row when called (`openWaitRow`) and replaces it by `WaitScope.rowId` at settle.** Scoped captures get `parentId`. The name comes from `tagElementConditions`, which records each locator in a `WeakMap`. The running row takes no screenshot or drain. The derived promise keeps rejection and `unhandledRejection` behaviour, and element waits are re-wrapped in `WebElementPromise`.
- **On Safari, switch to the session's own window handle before every click, sendKeys, clear and submit** (`DriverPatcherHooks.beforeInput`, `focusForInput`). Why: Safari delivers a synthesized click only to its frontmost window and safaridriver reports success either way. The dashboard opens behind via `dashboardLaunchCommand` (`open -n -g`). The shared `open -a Safari` caveat is in packages/core/CLAUDE.md.
- **`DETECTED_RUNNER` shadows the new `Metadata.runner` concept.** Where: `packages/selenium-devtools/src/index.ts`, exposed as the `detectedRunner` getter of the `#internals` object (typed `PluginInternals`); the field is `helpers/driverMetadata.ts` `detectedRunner`. Why unfixed: the repo-wide rename in `helpers/driverMetadata.ts` and `session-lifecycle.ts` is still open.
- **With `openUi: false` the detached backend is never stopped.** It exits through the backend's `idleExit` only after a dashboard has connected and gone (`src/helpers/detachedBackend.ts`); with no dashboard ever opened it keeps its port after the run, as before. Why unfixed: the URL may still be opened by hand after the run, and exiting when the last worker leaves would take that away.

- **A test outside any `describe` joins the root suite in progress** (`test-management.ts` `enterSuite`), so a bare `it()` in a later file is listed under the previous file's suite, and a rerun of that suite does not select it. Why unfixed: Cucumber steps also start with no suite name, from their step-definition file, so opening a root on a file change would give each `steps.js` a root of its own; the fix has to tell a step inside a scenario from a bare test.

## File size

Caps are eslint `warn`, not a CI gate.

- **`packages/selenium-devtools/src/index.ts` is over the file cap (726 lines by eslint's max-lines, 226 over 500).** Session and test-artifact seams are extracted (`test-artifacts.ts`). Remaining: the `PluginInternals` accessor bag and onCommand/onDriverCreated wiring, the next extraction if it grows.
- `packages/selenium-devtools/src/session-lifecycle.ts` is 551 lines by eslint's max-lines, 51 over 500.
- `packages/selenium-devtools/src/driverPatcher.ts` is 533 lines by eslint's max-lines, 33 over 500. The order mark's execute patch lives in `order-mark.ts`; only its slot threading is here.
