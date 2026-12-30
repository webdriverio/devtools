# Trace format fixtures

The hosted player always runs the newest reader, while the zips people open were written by whatever adapter version recorded them. Each zip here is a real trace from one version of the writer, and `../../trace-format-fixtures.test.ts` checks that the current reader (`openTraceArchive` and `readTracePayload`, as the player runs it, and `parseTraceZip`) still opens it with its commands, console output, network requests (a request still in flight as one with no status, a transport failure as status 0), DOM mutations, screencast frames, frame-snapshot screenshots, stored stylesheets and fonts, sources and metadata intact. A reader change that breaks an older trace fails `pnpm test`.

## What is here

| Fixture | Written by | Why it is kept |
|---|---|---|
| `wdio-mocha-2026-10-28-14977b93` | WDIO service, mocha example | Written before #508, so every frame-snapshot inlines its screenshot as a base64 data URI; PNG screenshots sit under `.jpeg` names |
| `selenium-mocha-2026-10-28-14977b93` | Selenium adapter, mocha example | Same format; a failed wait row, a failed `node:assert` row, and JPEG screencast frames beside PNG ones |
| `nightwatch-bdd-2026-10-28-14977b93` | Nightwatch adapter, BDD example | Same format; `waitForElementVisible` rows and a failed native assert row |
| `python-pytest-2026-10-28-14977b93` | Selenium for Python, pytest example | Same format; three browser sessions in one zip |
| `wdio-mocha-2026-11-10-ee505b9c` | WDIO service, mocha example | Written after #508 and #533: each frame-snapshot names its screenshot, stored once under `resources/`, with no inline base64, and `page-resources.ndjson` indexes the fixture site's stylesheet and font stored beside them; a failed `expect.toHaveText` row |
| `selenium-mocha-2026-11-10-ee505b9c` | Selenium adapter, mocha example | Same format; a failed wait row, a failed `node:assert` row, and JPEG screencast frames |
| `nightwatch-bdd-2026-11-10-ee505b9c` | Nightwatch adapter, BDD example | Same format; a failed native assert row |
| `python-pytest-2026-11-10-ee505b9c` | Selenium for Python, pytest example | Same format; several frame-snapshots sharing one stored screenshot |
| `wdio-mocha-2026-12-10-5d04b624` | WDIO service, a one-off mocha spec | Written after #621's writer change: a request the test outlived carries `_inFlight: true` beside HAR's placeholder status 0, next to a beacon that failed with `ERR_NAME_NOT_RESOLVED` and keeps status 0; a failed `waitForExist` row |
| `nightwatch-bdd-2026-12-10-5d04b624` | Nightwatch adapter, a one-off BDD test | Same format and the same two requests; a failed `waitForDisplayed` row |
| `wdio-race-2026-12-10-cd987102` | WDIO service, race example with `recordOrder` | Adds `trace.order` and `pageSeq` on placed actions; a failing run in which `/settings` answered before `/user` |
| `foreign-runner-2026-12-14-1.61.1` | Another test tool's trace mode, release 1.61.1 | Its layout before release 1.65: each assertion recorded twice, as a runner step holding the failure the test reported and as a browser call holding only "Expect failed"; call stacks in `.stacks` sidecars; frames and sources under `resources/`; page errors as `pageError` events; a transport failure stored as status -1 |
| `foreign-runner-2026-12-14-1.65.2` | Another test tool's trace mode, release 1.65.2 | Its current layout: a runner step and its browser call share one callId; a call's target kept in `subtitle`; frames named by path under `screencast/` (`file`, not `sha1`); sources under `src/<sha1>.<ext>`; attachments under `attachments/` |

The `14977b93` fixtures come from one `examples-smoke` CI artifact (run 40774299701 at `14977b93`, 2026-10-28); the two earlier smoke artifacts (2026-10-27) wrote the same format, so they add nothing a reader could break separately. The `ee505b9c` fixtures come from run 42769524119 at `ee505b9c` (2026-11-10), whose writer is main's after #508 and #533. The `5d04b624` fixtures come from local runs against `https://the-internet.herokuapp.com/slow` (2026-12-10), because the fixture site has no request that outlives a test; their home path was rewritten to `/home/runner/work/devtools/devtools` before reducing, with each stored source renamed to `src@<sha1>` of its new path, which is how the reader finds it, and the writer had already masked the site's cookies. The `foreign-runner` fixtures come from local headless Chromium runs of one spec (nested steps, a checkbox check and uncheck, console lines, an uncaught page error, a fetch answered 404, and a soft count assertion that fails) against `https://the-internet.herokuapp.com/checkboxes` (2026-12-14), one with each release, reduced with `--rewrite` so their paths read `/home/user/project`. The site's analytics calls fail in transport, which is how they hold a status -1 row. The `cd987102` fixture comes from a local headless Chrome run of the race example in trace mode with `recordOrder` (no CI job records the order), with the checkout path in its stack frames, source entry name and manifest rewritten to `/workspace/devtools`; its run had no stylesheet, so it adds `trace.order` coverage rather than a current-format fixture for WDIO.

Each `<name>.json` is the fixture's manifest: counts and key fields taken from the zip's raw entries when it was reduced, not through the reader, so a reader bug cannot write itself into the expectation.

## How a fixture is reduced

Real zips are mostly screenshots. `reduce-fixture.ts` keeps every entry, in the same order and under the same name, and changes only images:

- Each image resource (detected by its bytes, not its name) becomes a 1x1 image of the same format carrying its own resource name as a comment (a JPEG `COM` segment or a PNG `tEXt` chunk). The test reads that name back from each screencast frame and frame-snapshot screenshot, so a frame paired with the wrong resource still fails.
- In `.trace` streams, each `data:image/...;base64,` payload (the format before #508) is replaced by a 1x1 image of the same format. The rest of each line, the data URI prefix included, keeps its bytes.
- Every other entry keeps its bytes, stored stylesheets and fonts included, so the test can check each one's length against `page-resources.ndjson`. The zip is rewritten with yazl, as the writer does, with a fixed entry time so reducing the same source twice gives the same file.

This does not weaken what is tested: the reader never decodes an image beyond the first frame's header. It names each frame's resource and each stored stylesheet and font by entry for the player to read, and the test reads every one back. The only frame-snapshot HTML it reads is another tool's DOM snapshots, which keep their bytes. So what it can get wrong (which entries it finds, how it pairs frames with commands, how it parses every stream, how it builds a page from DOM snapshots) is all exercised on the original structure.

## Adding a fixture

When a release changes what the writer puts in a zip, add a trace from that release for each adapter whose output changed:

1. Take a short run's zip, ideally from a green `examples-smoke` CI artifact, which every CI run keeps for 7 days (`gh run download <run-id> -n examples-smoke`), which drives the local fixture site and so holds only its public demo credentials.
2. Reduce it, naming it `<example>-<capture date>-<short commit>`, with the example name starting with the adapter (`wdio`, `selenium`, `nightwatch`, `python`), or `foreign` for a zip another test tool wrote, with that tool's release in place of the commit:

   ```sh
   pnpm exec tsx packages/trace/tests/fixtures/trace-formats/reduce-fixture.ts <trace.zip> <name> "<where the zip came from>"
   ```

   A zip recorded outside CI carries its local path in stack frames and source names. `--rewrite <from>=<to>` replaces that prefix in every entry but images and renames each stored source to the sha1 of its new path, which is how the reader finds it:

   ```sh
   pnpm exec tsx packages/trace/tests/fixtures/trace-formats/reduce-fixture.ts <trace.zip> <name> "<where the zip came from>" --rewrite <local project path>=/home/user/project
   ```

3. Check what the zip carries before committing it: no tokens, private hostnames, user names or home paths outside the CI runner's `/home/runner/work`.
4. Run `pnpm test`. Keep older fixtures: each one is a format still in users' hands.

The manifest counts what a reader should show from the raw entries, for this writer and for others alike: one row per callId (a later stream's event winning, as two streams can record one action), runner steps that only group rows left out, a browser call titled by the runner step it renders under, frames and sources in every layout above, page errors as console lines, status -1 as a transport failure, and page text for a row another tool captured after (`after@` name or `after` phase) and for each row ending at or after that tool's first such capture (`describe-snapshot-text.ts`). A writer whose layout differs again may need those rules extended, and the reader with them.
