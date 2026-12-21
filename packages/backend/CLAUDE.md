# backend — design notes and known debt

Owns the dashboard server and the WS/HTTP contracts it serves, and builds trace zips with `trace`'s writer (`packages/backend/src`).

Framework-specific behavior is contained in `runner.ts` and `framework-filters.ts`. Both branch on a typed `TestRunnerId` from shared, never on a magic string.

## Design notes

- **Preserve & Rerun is gated on run capabilities, with no adapter code.** The button renders on `hasFailed && !runDisabled`, so an adapter advertising no run capabilities never shows it. `preserveBaseline` decides whether the rerun wipes the baseline it compares against; `packages/backend/tests/preserve-across-rerun.test.ts` holds it. Preserved attempts live in `#baselines`, outside the `#activeRun` accumulator. Preserving after a new run connects is a deliberate 409.
- **The run, stop and baseline routes answer only callers on this machine.** `POST /api/tests/run` starts a process from its body, so one `onRequest` hook, `onlyLocalCallers` (`src/local-caller.ts`), guards every route in `TESTS_API` and `BASELINE_API`: a loopback peer or one equal to the socket's local address, a `Host` naming loopback or the bound `hostname`, and no `Origin` or the dashboard's own (`http://` + `Host`). That stops DNS rebinding and other pages; adapters send no `Origin`. A dashboard on another machine therefore cannot run, stop, preserve or compare. A new route that acts on the machine or serves a preserved run goes in one of those constants, or in the hook's list.
- **A rerun does not travel down the worker socket.** `POST /api/tests/run` spawns a fresh process, and the socket carries only `clientConnected`/`clientDisconnected`. The single `workerSocket` limit is about which process owns dashboard state under `pytest -n`.
- **A backend nothing else stops exits through `idleExit`.** The Selenium adapter starts it detached so it survives the runner's tree-kill; `start({ idleExit })` (`src/idle-exit.ts`) calls back once a dashboard has connected and then no dashboard or worker socket stays open for `afterMs`. Before the first dashboard it never fires, so a run with `openUi: false` still leaves the backend serving. In-process backends (WebdriverIO, Nightwatch) don't pass it.
- Don't turn the `framework-filters` dispatch into a table lookup. It is a `switch` over `TestRunnerId` so CodeQL's `unvalidated-dynamic-method-call` query trusts the call site.

## Known debt

- **A CLI must be its own tsup leaf entry.** tsup hoists a module body shared by two entries into `dist/chunk-*.js`, where `import.meta.url` never equals `process.argv[1]`. `show-trace.ts` imports `start` from `index.ts`, which made index shared, so a "start if run directly" guard in `index.ts` is dead in every build. The live server is therefore its own leaf, `packages/backend/src/server.ts` (built to `dist/server.js`, shipped as the `devtools-backend` bin); `index.ts` stays library-only. A wrong tsup entry list fails silently, not with an error.
- `packages/backend/src/index.ts` is over the cap (504 lines by eslint's max-lines). The baseline route handlers are the next piece to move out, as `trace-routes.ts` was; they share `broadcastToClients` with the rest of the file.
- `packages/backend/src/baselineStore.ts` is over the cap (511 lines by eslint's max-lines, 11 over 500). Rerun tracking lives in `baseline/rerun-outcome.ts` (`RerunTracker`), not in the store.
