# core — design notes and known debt

Owns the framework-agnostic capture, reporting and transport logic that the three JS adapters share (`packages/core/src`).

## Design notes

- **A wait is one row named for what it waited for.** It is sent running with `startTime` and no result, then replaced by its numeric `id` at completion. Commands it issued carry that `id` as `CommandLog.parentId`; shared `nestCommands` (`packages/shared/src/command-tree.ts`) builds the tree.
- **A poll that failed under a wait that did not fail is not a failure.** Readers use shared `effectiveFailure` (`packages/shared/src/command-failure.ts`), not `commandFailure`. Under a failed wait, its children keep their errors.
- **BiDi is auto-attached in Service and Selenium.** Nightwatch is opt-in via `bidi: true` plus `webSocketUrl: true` in capabilities.
- **Stamp a row's `timestamp` at COMPLETION and keep invocation as `startTime`.** The page mutation stream is on real time, so an invocation-stamped row replays the page from before its own effect. `collector.captureCurrentDom` stamps `performance.timeOrigin`, not the drain clock.
- **A row that a retried command or an assertion is folded into keeps the earliest start, `foldedStartTime` (`core/folded-start.ts`).** Every JS adapter's replace path applies it (the WebdriverIO service's retry and matcher folds, Nightwatch's and Selenium's `replaceCommand` callers), so the time spent retrying stays on the row; the end and result are the latest poll's. A WebdriverIO `expect` row starts when its matcher began (`beforeAssertion`).
- **Live mode drains the collector after any command that could move the page.** Not only at navigation: the nav hook is deferred behind injection and a settle. Selenium's drain is serialized on a tail because the driver patcher does not await `onCommand`; an overtaken batch strands every later row.
- **`reattributeDomAnchors` (`packages/trace/src/trace-mutations.ts`) only pulls an anchor born after the last logged command, and only when no later command completed.** Pulling anchors earlier otherwise steals the new page's DOM from rows still on the old one. It is also never pulled earlier than the newest timestamp already in the stream (`floor`).
- **Every per-action snapshot probe is timeout-guarded** (`core/action-snapshot.ts` `probe`; the timeout constant is `SNAPSHOT_DRIVER_PROBE_TIMEOUT_MS` in `core/with-timeout.ts`). Nightwatch's `browser.getCurrentUrl()`/`getTitle()` are queued and hang inside the command hook.
  `runWith` treats a `null` script result as its fallback, because a driver answering `null` would otherwise lose the whole snapshot.
- **`filmstrip` lives on `BaseDevToolsOptions`.** All three adapters implement it. Finalize contexts must spread `[...accumulated, ...live recorder frames]`, or a mid-run slice is blank. Dense frames supersede the sparse per-action filmstrip.
- **Per-test Allure attach goes through `core/allure-artifacts.ts` `AllureAttachSink`.** An undefined sink means produce-only. Selenium's runner hooks must be awaited, or the attach lands on the next test.
- **Run identity is env-propagated.** Every worker socket carries `?runId=` from `core/run-id.ts` `resolveRunId()` (`WORKER_WS_QUERY`). WDIO stamps it in `onPrepare`, so all workers agree.
  Don't derive it from `process.ppid`: two sequential single-process runs would share an id and inherit each other's state.
- **The replayed DOM is masked, and secrets are redacted from everything sent and written.** `maskInputs` (password fields, default on) and `maskSelectors` mask the replayed page (`packages/shared/src/types.ts` `BaseDevToolsOptions`, applied by `packages/script/src/masking.ts`); Python uses `mask_inputs`/`mask_selectors`, env `DEVTOOLS_MASK_INPUTS`/`DEVTOOLS_MASK_SELECTORS`.
  Redaction is value-based: `shared/src/secret-redaction.ts` `createSecretRedactor` builds the rule (raw, JSON-escaped, URL- and form-encoded, XML-escaped for a page source Python sends raw) and `shared/src/redaction-walk.ts` applies it, also by key for credential headers (`AUTH_HEADER_NAMES` under `HEADER_KEYS`) and cookie values. The set is `secrets` plus, while `maskInputs` is on, every value typed into a password field, read before the keys are sent (core `noteTypedInput`). A read that fails, times out or cannot be issued counts as a password (shared `redactsTypedText`, `typedSecret` in `mirror-vectors.json`) and warns once per configure, naming no value; a read that answers with no type does not. Nightwatch's `setPassword` needs no read.
  It runs where data leaves a JS adapter: core `sendUpstream` (live frames) and trace `writeTraceZip` (`redactor`). Python mirrors both files and redacts in `WSClient.send_json`; the backend builds its zip from those frames, so it needs no redactor. Redaction never touches capturer state, so the read-value registry and row replacement still see real values. `@wdio/devtools-trace-query` redacts again when it reads a finished zip (`packages/trace-query/src/redaction.ts`): it learns typed passwords from the rows and the recorded DOM rather than a field read, and adds forms only a finished trace holds (Python's per-character list, a value's parts, an assertion title's cut start).
  Debt: pixels, a value typed into a non-password field unless listed in `secrets` (or its field's read went unanswered, which over-redacts it everywhere), native apps, live frames sent before the password was typed, and a JS runner's command-line secret reaching Run-all and Rerun as the placeholder. Treat a zip as sensitive as the run; `shared/src/element-scripts.ts` dropping `value`/`href` is pruning, not redaction. The conformance rules `typed-password-never-sent` and `credential-headers-redacted` hold every adapter to it.
- **On Chrome 156 and 157 (non-Appium), a capture call has a ceiling, because those versions never answer a BiDi command for a `window.open()` tab** (crbug 571161446, fixed in 158.0.8106.0). `core/capture-call-guard.ts` `captureCeilingsApply` decides it from the capabilities; on every other session `CaptureCallGuard.run` calls straight through, because a drain answering after a ceiling has already emptied the page buffer.
  A call that loses aborts its `AbortSignal` and resolves its fallback; a drain's fallback `CAPTURE_CALL_TIMED_OUT` means "did not answer", so nothing is re-injected. BiDi setup goes through `CaptureCallGuard.setup` with the same ceiling (`BIDI_SETUP_TIMEOUT_MS`). Python mirrors only the setup ceiling (`capture_calls.py`).
  Don't add state across calls (a skipped tab, window tracking): one call's timeout disabling another tab's capture was the worst bug in three reviews, so a hung popup paying a ceiling per call is accepted. Residual: a ceiling ends our wait, not the driver's, and the test's own commands to the popup are not covered.
- **`ActionSnapshot` carries no session identity.** Resolution is by completion timestamp, so a same-millisecond tie across concurrent sessions in one process can pick the wrong capture.

## Known debt

- **`replaceCommand` has two semantics.** Selenium mutates in place and keeps `_id`/`id` for chained calls; Nightwatch splices and reissues.
  Where: `packages/selenium-devtools/src/session.ts`, `packages/nightwatch-devtools/src/session.ts`. Why unfixed: runner integrations differ, so storage stays adapter-specific.
- **Retry-aware retention reads one ledger, and it degrades for Nightwatch.** `core/attempt-tracker.ts` `TestAttemptTracker` is keyed by the retry-stable uid; `packages/trace/src/trace-retention.ts` groups by test.
  Nightwatch `--retries` re-runs internally with no attempt field, so only the final attempt is seen and the policies other than `retain-on-failure` degrade. WDIO `specFileRetries` spawns workers the process-scoped ledger cannot see.
  Why unfixed: the attempt data lives only in undocumented Nightwatch internals.
- **Multi-process parallel runs get one run id per worker in Selenium and Nightwatch.** jest/vitest workers and `test_workers` have no launcher hook to stamp first, so each worker reads as a new run.
  Where: `core/run-id.ts`. Why unfixed: no launcher-side hook exists for these runners.
- **`ActionSnapshot` session identity is a shared-contract change.** Where: `core/action-snapshot.ts`, `packages/trace/src/trace-frame-snapshots.ts`. Why unfixed: fixing it needs `sessionId` on the snapshot and a keyed index; the failure needs threaded drivers in one process to hit.
- **Nightwatch inline Allure attach is unsupported.** Where: `packages/nightwatch-devtools`. Why unfixed: `nightwatch-allure` is post-hoc and `allure-js-commons` no-ops in a Nightwatch run; revisit if a runtime adapter appears.
- **`restoreBrowserFocus` (`core/browser-focus.ts`, `open -a Safari`) can focus the user's own Safari window.** WDIO and Nightwatch still call it once after bring-up in live mode; Selenium switches the window handle per input.
  Why unfixed: the per-input switch is not ported. Python's `restore_browser_focus` (`packages/selenium-devtools-py/src/selenium_devtools/device.py`) is not checked for this.

## File size

Caps are eslint `warn`, not a CI gate.

- `packages/core/src/session-capturer.ts` is over the cap (563 lines by eslint's max-lines, 63 over 500). The drain ingestion (`processTracePayload` with `#tagBrowserConsoleLogs`, `#acceptedNetworkRequests`, `#listNetworkRows` and `#ingestMutations`) is the next extraction.
