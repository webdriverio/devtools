# app — design notes and known debt

Owns the dashboard and trace-player UI, served by the backend and by the hosted player (`packages/app/src`).

## Rules

- A zip records no test state; a row's outcome is derived from its rows by shared's `trace-outcome.ts`, which `@wdio/devtools-trace-query` reads too, so the player and the query library cannot disagree.
- Where a test tree is shown (a live testrunner session, or several traces opened as a run), it lists each test's actions under the test, grouped by `components/sidebar/entry-actions.ts`, and there is no other action list. Elsewhere (a single trace, a session with no tests) the actions are the list in its place.
- A command's row in the tree is the step or test whose uid it carries, else the deepest row whose reporter start/end window holds its start, searched only under the deepest row holding every command of the test it names. Matching on uid alone puts every WebdriverIO Cucumber action outside the tree, since its reporter and its service name the same scenario and step differently; Compare windows steps by time for the same reason.
- Run start and one entry resetting inside a run share the `clearExecutionData` scope. `ClearExecutionDataWsPayload.runStart` disambiguates on the wire, since popouts see only WS. Don't infer it from uid vs `activeRerunSuiteUid`: that latch outlived its rerun and skipped the next run's wipe. A backend test asserts the flag ships.
- Rows of parallel workers are told apart by the connection they arrived on, never by time alone: the backend numbers it on each message, `noteWorker` keeps it beside the row (`packages/shared/src/worker-rows.ts`), and `besideWorkersOf` filters pages, commands and requests to one test's own. A trace holds one worker's rows, so nothing is numbered there.
- Live messages are applied once per frame (`controller/message-batch.ts`), so a burst of rows costs one render. A test that reads the UI right after sending must wait a frame.
- The Errors tab opens on a run's first failure only (`controller/failure-watch.ts`); a later one must not take the view the user chose. A clicked action brings Source back in its place, unless the user opened Errors themselves.
- **One selection.** The panels, the replayed page and the studio read the same contexts and tell each other nothing else: a step is selected with `show-command`, which all of them follow. A panel is added in `workbench/dock-tabs.ts`.
- **The look is tokens and skins.** `core/studio.css` holds the dashboard's colours and type; a shared component imports the rules that are not a token from `studio/skins/`. A new component needs a skin only where the tokens do not do it.
- The studio extends `studio/story-view.ts`: which step is on, following a live run, playback, and what a rerun starts over; `studio.ts` draws.
- **Several failed suites are one run request.** `sidebar/failed-runs.ts` puts them in `RunnerRequestBody.groups`, one group per suite, with `parallel` as the limit (1 with the Parallel switch off); the backend starts them. The app never launches one after another itself, and a group's own `clearExecutionData` clears only that group's rows.

## Known debt

- **Two parallel workers' rows can still be confused by time.** Where: `components/sidebar/entry-actions.ts` `timePlacer`. A test named differently from its row (WebdriverIO Cucumber) is anchored to the deepest row holding all its commands; when another worker's row at the same depth also holds that whole span, the later-starting one wins. Why unfixed: a command's worker is known in a live run (shared `workerOf`), a test row's is not; the fix is to note the worker on the suite updates too.
- **Live commands arrive in arrival order; bound rows by time, not array index.** Nightwatch flushes native asserts in one batch at test-end, so an array neighbour can be an assert that ran earlier. Order by `(startTime ?? timestamp, sequence ?? 0, index)` in `components/browser/mutation-at-command.ts`. Residual: a submit click whose end, destination birth and next command's start share one millisecond still shows its pre-navigation page; the last row is deliberately unbounded.
- **Compare's network order assumes the runner and browser share a clock.** Where: `components/workbench/compare/network-diff.ts` `finishedBefore` compares browser-clock request times with runner-clock command starts. On a remote grid with clock skew a request can move across a command boundary and show a false `order` difference. Why unfixed: no adapter measures the Node-to-browser offset yet.
- **`snapshot.ts` is over the file cap** (894 lines by eslint's `max-lines` count, against 500). The mutation handlers live in `mutation-replay.ts`; next extraction: the highlight and element-overlay handlers (`#clearHighlight` to `#copyLocator`).
- **`components/workbench/compare/styles.ts` is over the file cap** (514 lines by eslint's max-lines). Next extraction: the network section's rules (`.net-*`) into a stylesheet of their own.
- **`controller/DataManager.ts` is over the file cap** (513 lines by eslint's `max-lines` count, against 500).
