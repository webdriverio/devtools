# @wdio/devtools-backend

The server that the three adapter packages connect to and the dashboard UI talks to. Published to npm as `@wdio/devtools-backend` (it's on [CONTRIBUTING.md](../../CONTRIBUTING.md)'s list of published packages, has a `prepublishOnly` build, and ships the `devtools-backend` and `show-trace` bins); the adapters depend on it rather than vendoring it.

## Responsibilities

- **Fastify HTTP server** — REST endpoints for preserve/clear/run/stop and the dashboard's baseline pair lookups.
- **WebSocket gateway** — one connection per adapter worker, one per dashboard client. Adapter events fan out to every connected dashboard.
- **Baseline store** (in-memory) — captures a snapshot of a failing test attempt, plus per-uid metadata, so the "Preserve & Rerun" flow can show a side-by-side diff.
- **Rerun spawner** (`runner.ts`) — spawns the user's `wdio` / `nightwatch` / `selenium` binary with rerun filters built from the dashboard's payload.
- **Worker-message handler** — dispatches messages from spawned workers (config path, session id, video path, ...).
- **Trace serving** (`show-trace.ts`): serves recorded `trace.zip`s in a read-only **trace-serve** mode that backs the DevTools UI's trace player, which reads each zip itself. No worker connects in this mode.

## Framework awareness

Lives only in `runner.ts` and `framework-filters.ts`. Both branch on a typed `TestRunnerId` from `@wdio/devtools-shared` (never a magic string). `framework-filters.ts` uses an explicit `switch` over the runner id rather than a Map/object lookup so CodeQL's `unvalidated-dynamic-method-call` query trusts the dispatch.

## Trace serving / `show-trace`

Trace mode (see the [root README](../../README.md#-trace-mode-tracezip)) writes a portable `trace.zip`; the backend is what opens it back up.

- **CLI** (`src/show-trace.ts`): `runShowTraceCli` resolves its arguments, each a zip or a folder searched for zips (`trace-files.ts`), and serves them through `start({ traceRun })` in trace-serve mode, which lists them at `TRACE_API.run` and serves each one's bytes at `TRACE_API.zip` by its position in that list (never by a path from the request). The app reads every zip itself, with the same reader the hosted player runs: one zip opens directly in the player, several are listed with their outcomes. It then prints the URL and opens the default browser. Run it from this repo with the root script:

  ```sh
  pnpm show-trace path/to/trace.zip
  pnpm show-trace test-results/      # every zip under the folder, as a list
  ```

  With `--html <file>` it serves nothing: `trace-report.ts` writes the player and the zips into one HTML file, from the single-file build of the app (`@wdio/devtools-app`'s `dist/report/index.html`). The zips are embedded as base64 in a script element the page never runs, and the page's policy lets it run only the player and load only what a replayed page shows (images, stylesheets and fonts).

  The same entry is shipped as a `show-trace` **bin** by the backend (`./dist/show-trace.js`) and by each adapter (`@wdio/devtools-service`, `@wdio/selenium-devtools`, `@wdio/nightwatch-devtools` each ship a thin `bin/show-trace.mjs`), so `npx show-trace <trace.zip>` works in any project that installs an adapter; backend need only be a transitive dependency. In trace-serve mode the server skips the worker/rerun machinery; in live mode `TRACE_API.run` answers 204, which is how the app tells the two apart on boot. `start({ trace })` still serves a payload a caller reconstructed at `TRACE_API.get` (204 there otherwise), typed `LegacyTracePlayerData`: the shape backends from before the app read zips served for one zip, each frame carrying its image inline as base64 `screenshot`. The app probes it when no zips are listed and plays the payload; frames without an inline image are left out of the filmstrip. It is one of the backend's two bins; the other, `devtools-backend` (`./dist/server.js`), starts the live dashboard server described under [Public API](#public-api).

- **Reader** (`packages/trace/src/trace-reader.ts`, with sibling `trace-reader-{constants,types,utils,groups}.ts` and the zip index `zip-index.ts`), which the app runs: `openTraceArchive` and `readTracePayload` reconstruct a `TracePlayerData` payload from the archive's streams, leaving frame images, stored network bodies and stored page resources in the zip, named by entry, for the player to read as it shows them. It accepts this repo's own exporter output **and foreign zips** written by other tools (every `.trace` entry is an action-event stream, every `.network` a HAR stream, `.stacks` sidecars carry call stacks). It rebuilds:
  - **commands**: from `before`/`after` action events, with call source, result, error and pointer hit point (the player shows each the nearest screenshot frame);
  - **DOM mutations** — from the `.mutations` NDJSON stream (drives the player's DOM time-travel);
  - **network** — HAR entries from `.network` streams;
  - **console** — from `console`/`stdout`/`stderr` events;
  - **a11y snapshots** — the per-action `-snapshot.txt` accessibility tree, keyed onto each command's `snapshotText` (drives the A11y tab);
  - **transcript** — `transcript.md`, surfaced verbatim in the player's Transcript tab;
  - plus the filmstrip frames, sources, and the `tracingGroup` action tree (Feature → Scenario → Step nesting).

Because the archive uses that portable, standard trace-viewer format, the same `.zip` also opens in compatible standalone trace viewers, and its on-disk format is what an Allure report's **embedded trace viewer** reads (Allure ≥ 2.35).

## Public API

Two build entries, and they are deliberately separate files.

- **Library entry** (`src/index.ts` → `dist/index.js`), consumed in-process by the other workspace packages: adapter launchers call `start({ port, hostname })` and receive the bound port, then `stop()` on teardown. The dashboard accesses the running server via the documented HTTP routes (`packages/shared/src/baseline.ts`, `packages/shared/src/runner.ts`) and WS scopes (`packages/shared/src/ws.ts`, `packages/shared/src/routes.ts`).

- **CLI entry** (`src/server.ts` → the executable `dist/server.js`), shipped as the `devtools-backend` bin, which starts the same server on its own instead of from an adapter's launcher:

  ```sh
  npx @wdio/devtools-backend --port 8080 --hostname 0.0.0.0
  ```

  - `--port <number>` (or `--port=<number>`): preferred port; a free one is chosen if it's taken.
  - `--hostname <host>` (or `--hostname=<host>`): host to bind, `localhost` by default. A dashboard opened from another machine can watch a run, but only this machine can run, stop, preserve or compare tests.
  - `-h`, `--help`: print usage and exit without starting.

Don't collapse the CLI back into `index.ts` behind a "start if run directly" guard: `show-trace.ts` imports `start` from index, which makes index a shared module whose body tsup hoists into `dist/chunk-*.js`, and there `import.meta.url` is the chunk's own path and can never equal `process.argv[1]`, so the guard is dead in every build (`node dist/index.js` exited 0 without ever serving); a leaf entry keeps its body in its own output file, which is why `show-trace.js` self-starts correctly.

For the full picture of how events flow adapter → backend → dashboard, see [ARCHITECTURE.md](../../ARCHITECTURE.md).
