# backend — design notes and known debt

Owns the dashboard server and the WS/HTTP contracts it serves, and builds trace zips with `trace`'s writer (`packages/backend/src`).

Framework-specific behavior is contained in `runner.ts` and `framework-filters.ts`. Both branch on a typed `TestRunnerId` from shared, never on a magic string.

## Design notes

- **Preserve & Rerun is gated on run capabilities, with no adapter code.** The button renders on `hasFailed && !runDisabled`, so an adapter advertising no run capabilities never shows it. `preserveBaseline` decides whether the rerun wipes the baseline it compares against; `packages/backend/tests/preserve-across-rerun.test.ts` holds it. Preserved attempts live in `#baselines`, outside the `#activeRun` accumulator. Preserving after a new run connects is a deliberate 409.
- **A rerun does not travel down the worker socket.** `POST /api/tests/run` spawns a fresh process, and the socket carries only `clientConnected`/`clientDisconnected`. The single `workerSocket` limit is about which process owns dashboard state under `pytest -n`.
- **A backend nothing else stops exits through `idleExit`.** The Selenium adapter starts it detached so it survives the runner's tree-kill; `start({ idleExit })` (`src/idle-exit.ts`) calls back once a dashboard has connected and then no dashboard or worker socket stays open for `afterMs`. Before the first dashboard it never fires, so a run with `openUi: false` still leaves the backend serving. In-process backends (WebdriverIO, Nightwatch) don't pass it.
- Don't turn the `framework-filters` dispatch into a table lookup. It is a `switch` over `TestRunnerId` so CodeQL's `unvalidated-dynamic-method-call` query trusts the call site.

- **The dashboard's MCP tools are one list, served two ways.** `src/mcp/tools.ts` defines them; the `/mcp` route answers them in-process (`mcp/handlers.ts`) and the `devtools-mcp` bin (`src/mcp-stdio.ts`, its own tsup leaf like `server.ts`) forwards each call to a running dashboard it finds under `~/.wdio-devtools/live` (`liveDashboards` in `mcp/discovery.ts`, `LiveDashboardSelection` in `mcp/live-selection.ts`): the only one running, else the one the user picked with `live_select` (`mcp/forward.ts` adds `live_dashboards` and `live_select`, and sends a trace id's calls to the dashboard that opened it). `/api/live/*` and `/mcp` exist only in a run with `mcp` on a loopback bind (an all-interfaces bind records `localhost`; any other host gets a warning and no MCP), and answer only a caller on this machine with no Origin and a loopback Host (`local-caller.ts`). A dashboard started with `mcp` writes its record after it listens and removes it on exit; a record whose process is gone is dropped by the next reader.

## Known debt

- **A CLI must be its own tsup leaf entry.** tsup hoists a module body shared by two entries into `dist/chunk-*.js`, where `import.meta.url` never equals `process.argv[1]`. `show-trace.ts` imports `start` from `index.ts`, which made index shared, so a "start if run directly" guard in `index.ts` is dead in every build. The live server is therefore its own leaf, `packages/backend/src/server.ts` (built to `dist/server.js`, shipped as the `devtools-backend` bin); `index.ts` stays library-only. A wrong tsup entry list fails silently, not with an error.
- `packages/backend/src/baselineStore.ts` is over the cap (511 lines by eslint's max-lines, 11 over 500). Rerun tracking lives in `baseline/rerun-outcome.ts` (`RerunTracker`), not in the store.
