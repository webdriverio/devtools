# app — design notes and known debt

Owns the dashboard and trace-player UI, served by the backend and by the hosted player (`packages/app/src`).

## Rules

- A zip records no test state; a row's outcome is derived from its rows by shared's `trace-outcome.ts`, which `@wdio/devtools-trace-query` reads too, so the player and the query library cannot disagree.
- Where a test tree is shown (a live testrunner session, or several traces opened as a run), it lists each test's actions under the test, grouped by `components/sidebar/entry-actions.ts`, and the workbench gets `actionsInTree` and renders no action pane of its own. Elsewhere (a single trace, a session with no tests) the workbench's action pane is the list. Metadata is a dock tab in every mode.
- A command's row in the tree is the step or test whose uid it carries, else the deepest row whose reporter start/end window holds its start, searched only under the deepest row holding every command of the test it names. Matching on uid alone puts every WebdriverIO Cucumber action outside the tree, since its reporter and its service name the same scenario and step differently; Compare windows steps by time for the same reason.
- Run start and one entry resetting inside a run share the `clearExecutionData` scope. `ClearExecutionDataWsPayload.runStart` disambiguates on the wire, since popouts see only WS. Don't infer it from uid vs `activeRerunSuiteUid`: that latch outlived its rerun and skipped the next run's wipe. A backend test asserts the flag ships.

## Known debt

- **Two parallel workers' rows can still be confused by time.** Where: `components/sidebar/entry-actions.ts` `timePlacer`. A test named differently from its row (WebdriverIO Cucumber) is anchored to the deepest row holding all its commands; when another worker's row at the same depth also holds that whole span, the later-starting one wins. Why unfixed: `CommandLog` carries no worker or spec, so nothing else tells them apart; the fix is a worker key on it in `shared`.
- **`components/workbench.ts` is over the file cap** (699 lines by eslint's `max-lines` count, against 500). Next extraction: the device-column sizing (`#deviceColumnHeight`, `#deviceFillWidth`, `#verticalSplitMax`) into a helper of its own.
- **Live commands arrive in arrival order; bound rows by time, not array index.** Nightwatch flushes native asserts in one batch at test-end, so an array neighbour can be an assert that ran earlier. Order by `(startTime ?? timestamp, sequence ?? 0, index)` in `components/browser/mutation-at-command.ts`. Residual: a submit click whose end, destination birth and next command's start share one millisecond still shows its pre-navigation page; the last row is deliberately unbounded.
- **Compare's network order assumes the runner and browser share a clock.** Where: `components/workbench/compare/network-diff.ts` `finishedBefore` compares browser-clock request times with runner-clock command starts. On a remote grid with clock skew a request can move across a command boundary and show a false `order` difference. Why unfixed: no adapter measures the Node-to-browser offset yet.
- **`#videos` in `snapshot.ts` is only pushed to, so the "Recording N" dropdown accumulates across runs.** Where: `packages/app/src/components/browser/snapshot.ts`. Why unfixed: the component listens only to `screencast-ready` and never learns a run started.
- **`snapshot.ts` is over the file cap** (671 lines by eslint's `max-lines` count, against 500). The mutation handlers live in `mutation-replay.ts`; next extraction: the highlight and element-overlay handlers (`#clearHighlight` to `#copyLocator`).
- **`components/workbench/compare/styles.ts` is over the file cap** (514 lines by eslint's max-lines). Next extraction: the network section's rules (`.net-*`) into a stylesheet of their own.
