# @wdio/opentelemetry

Pushes the results of a devtools run to an OpenTelemetry collector, so test history is searchable over time. Each attempt of each test becomes a span named after the test, stamped with the trace and span ids the run minted when the attempt started. With `--trace-zips` the attempt's actions become its child spans. Spans are the only signal the CLI sends: a test's pass or fail, duration and failure live on its root span.

## Usage

```sh
npx --package=@wdio/opentelemetry wdio-otel push out/devtools-artifacts-*.json \
  --artifact-base-url https://bucket.example/run-1
```

| Option | Meaning |
|---|---|
| `--artifact-base-url <url>` | Base URL the trace zips are served from. Each zip's `devtools.artifact.url` is this base with the artifact path appended to its path, and a query on the base (e.g. a container-wide SAS token) is kept on every link. Needs no zip to be read. |
| `--run-id <id>` | Run identity stamped as `devtools.run.id` on every manifest's spans. Default: each manifest's `runId`, else its `sessionId` (with a warning). |
| `--trace-zips` | Read each test's final-attempt trace zip and push its actions as child spans. Off by default, so the CLI reads no zip. A zip that is missing or unreadable warns and skips that test's actions; the rest of the push goes ahead, and the CLI then exits 1 naming each unreadable zip. |
| `--console-messages` | Push console warnings and errors as span events, with their text. Needs `--trace-zips`; without it the flag has no effect and the CLI warns. Off by default. See the console note under Telemetry. |
| `--ignore-parent-sampling` | Push manifests recorded under an unsampled `TRACEPARENT` anyway. By default such a manifest is skipped with a warning. |
| `--dry-run` | Print spans to stdout instead of exporting. Needs no collector. |

The package is `@wdio/opentelemetry` and installs the `wdio-otel` bin. Each manifest keeps its own run: its `runId`, or its `sessionId` with a warning when it has none. `--run-id` names every manifest's run instead. Manifests that share a run id form one run: every span of that run carries the same `devtools.run.id`. An input problem that stops the whole push (a manifest that cannot be read, is not JSON, is not an artifacts manifest, or not a manifest version the reader accepts) fails before anything is exported: every problem is listed and the exit is non-zero. A manifest newer than this reader is skipped with a warning; when every manifest is newer, nothing is pushed and the exit is 1.

Spans are exported in sequential batches of 512, and the queue is flushed each time 4096 emitted spans are waiting, then once more at the end. A failed batch stops the push and exits 1 with a message of this form:

```
wdio-otel: export failed: <n> span(s) reached the collector, <m> emitted span(s) did not, and tests <a>..<b> were not sent: <cause>
```

The `and tests ... were not sent` clause appears only when some tests had not been emitted yet. Batches sent before the failure stay on the collector, so the push can be partial. Rerunning after fixing the collector pushes the whole set again. For a manifest that carries attempt records the ids are the same on every push, so a backend that dedupes by span id keeps one copy; without attempt records the root ids are random and each push adds new roots.

## Programmatic API

Import `loadManifests` and `pushManifests` to push from code instead of the CLI. Their signatures, from `src/load-manifests.ts` and `src/push.ts`:

```ts
export function loadManifests(files: string[]): {
  loaded: ManifestInput[]
  problems: string[]
  skipped: string[]
}

export async function pushManifests(options: PushManifestsOptions): Promise<PushResult>

interface PushManifestsOptions {
  manifests: ManifestInput[]
  artifactBaseUrl?: string
  traceZips?: boolean
  consoleMessages?: boolean
  ignoreParentSampling?: boolean
  runId?: string
  dryRun?: boolean
  warn: (message: string) => void
}

interface PushResult {
  summary: string
  unreadable: string[]
}
```

`ManifestInput` is `{ file, manifest, mtimeMs }`, as `loadManifests` returns it; `manifest` is opaque, so take it from `loadManifests` rather than building it. `loadManifests` reports unreadable or invalid files in `problems` and manifests newer than this reader in `skipped`, instead of throwing. `pushManifests` takes the options the CLI flags map to, reads the CI metadata, the service name and resource attributes, and the OpenTelemetry exporter settings from `process.env`, as the CLI does, so the push goes where that env says. It sends each warning to `warn`, and returns the `unreadable` paths of `--trace-zips` zips that could not be read; the CLI exits 1 when there are any.

```ts
const { loaded, problems, skipped } = loadManifests(['test-results/devtools-artifacts-run.json'])
skipped.forEach((message) => console.warn(message))
if (problems.length || !loaded.length) throw new Error(problems.join('\n') || 'no manifest loaded')
const result = await pushManifests({
  manifests: loaded,
  artifactBaseUrl: 'https://bucket.example/run-1',
  traceZips: true,
  warn: console.warn
})
```

Manifest versions: the reader accepts every version from the oldest it still reads through the current one. The rule for when a version bumps is in `packages/shared/src/artifacts-manifest.ts`. A manifest older than that range is an error. A manifest from a newer devtools is skipped with a warning, and the other manifests are still pushed; upgrade `@wdio/opentelemetry` to read it.

## Recording side

WebdriverIO can push without the CLI: the service's `otel` option (`{ artifactBaseUrl, traceZips }`) pushes the run's manifests when the run ends, with this package's `OTEL_EXPORTER_OTLP_*` configuration. It applies in trace and telemetry modes; live mode ignores it with a warning.

Record with `mode: 'telemetry'` when you want only the telemetry. It runs no backend, opens no window and captures no per-action state. It writes the artifacts manifest and no zips, which is all `wdio-otel` needs without `--trace-zips`.

Use `mode: 'trace'` with `traceGranularity: 'test'` when you also want the actions as child spans. Each test then gets its own zip, and `--trace-zips` reads it. With session or spec granularity the zips are shared: those tests still get their root span and, with `--artifact-base-url`, the shared zip's URL, but no action spans (`--trace-zips` warns once per manifest). `tracePolicy: 'on'` keeps every zip. In trace mode the manifest is written only with `emitArtifactsManifest: true`; WebdriverIO also writes it when an Allure reporter is configured and Selenium when an allure-js-commons runtime is active, unless `emitArtifactsManifest: false` is set; Nightwatch only with the option. Under a retain policy the zips of passing tests are dropped; the push still covers those tests, and the dropped zips are simply not linked or read.

## Configuration

The collector is set with the standard OpenTelemetry variables, which the CLI and `pushManifests` read from `process.env`:

- `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`: where and how to send
- `OTEL_SERVICE_NAME`: service name (default `devtools-tests`)
- `OTEL_RESOURCE_ATTRIBUTES`: resource attributes such as branch, commit and CI run id. Put low-cardinality run identity here.

`OTEL_RESOURCE_ATTRIBUTES` is a comma-separated list of `key=value` pairs. Each value is URL-decoded, so a value containing a comma is written with `%2C` (and a literal `%` as `%25`). The `,` and `=` characters in keys and values must be percent-encoded, and one malformed entry drops every attribute in the variable (the CI and default values remain). Prefer the names from the [OpenTelemetry semantic conventions](https://opentelemetry.io/docs/specs/semconv/) (`service.*`, `deployment.environment.name`, `vcs.*`, `cicd.*`) over invented ones, so backends and dashboards recognise them. The attributes this package sets itself are listed below.

With the WebdriverIO service, the push runs in the `wdio` launcher process at the end of the run, so set these variables on the process that runs `wdio`, not in a worker.

## CI metadata

Under GitHub Actions (`GITHUB_ACTIONS=true`) or GitLab CI (`GITLAB_CI=true`) the CLI adds these resource attributes to every span, from the variables shown. An empty variable counts as unset, and the first listed variable that is set wins.

| Attribute | GitHub Actions | GitLab CI |
|---|---|---|
| `cicd.pipeline.name` | `GITHUB_WORKFLOW` | `CI_PIPELINE_NAME`, else `CI_PROJECT_PATH` |
| `cicd.pipeline.run.id` | `GITHUB_RUN_ID` | `CI_PIPELINE_ID` |
| `cicd.pipeline.run.url.full` | `GITHUB_SERVER_URL`/`GITHUB_REPOSITORY`/actions/runs/`GITHUB_RUN_ID`, only when all three are set | `CI_PIPELINE_URL` |
| `vcs.ref.head.name` | `GITHUB_HEAD_REF`, else `GITHUB_REF_NAME` | `CI_MERGE_REQUEST_SOURCE_BRANCH_NAME`, else `CI_COMMIT_REF_NAME` |
| `vcs.ref.head.revision` | `GITHUB_SHA` | `CI_COMMIT_SHA` |

A key set in `OTEL_RESOURCE_ATTRIBUTES` overrides the detected value. Other CI systems are not detected, so set the attributes by hand, for example:

```sh
OTEL_RESOURCE_ATTRIBUTES=vcs.ref.head.name=main,vcs.ref.head.revision=$COMMIT_SHA,cicd.pipeline.run.id=$BUILD_ID
```

## Stamped ids and TRACEPARENT

The run mints each attempt's trace and span ids when the attempt starts, and writes them into the manifest with the run id. `wdio-otel` uses those ids as they are, so for a manifest that carries `attempts`, pushing it twice produces the same spans, and an attempt's root span has the span id the manifest names. A test whose manifest entry carries no `attempts` gets random root ids on each push. Child spans take ids derived from their root's span id and their position, so they are stable across pushes whenever their root is.

If the process that starts the run has a `TRACEPARENT` environment variable (the W3C trace context header a CI job can set), the run reads it once, and each attempt joins that trace: every root span is a child of the CI parent span, and the manifest records the parent under `parent`. Retried tests therefore show every attempt under the same CI trace. A `TRACESTATE` variable is carried along when set. An invalid `TRACEPARENT` is logged and ignored.

A manifest recorded under an unsampled `TRACEPARENT` is skipped with a warning, since the backend would drop its spans. `--ignore-parent-sampling` pushes it anyway, and then its spans name a parent the backend never received. A manifest without a `TRACEPARENT` is always sampled.

Without `TRACEPARENT`, every attempt of a test shares one trace, so a retried test's attempts sit side by side. That trace id is derived from the run id and the test's uid, so tests that share a uid in one run, such as the same test on two browsers in parallel (the uid is built from the spec file and title, not the browser), share a trace and differ by their browser attributes. Each attempt is a root span. There is no run root span: a run is the set of spans that share a `devtools.run.id`. A whole run is deliberately not one trace, because backends limit the size of a single trace. Parallel Selenium and Nightwatch workers that each mint their own run id form separate runs.

## Sending to a hosted platform and separating projects

The upload is an OTLP/HTTP push, configured only through the standard OpenTelemetry variables:

- `OTEL_EXPORTER_OTLP_ENDPOINT`: the base URL; spans are sent to `/v1/traces` under it
- `OTEL_EXPORTER_OTLP_HEADERS`: the platform token
- `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`: which project and environment the spans belong to

Keep tokens in CI secrets, never in files.

Examples (check each platform's current docs; endpoints and header names change):

| Platform | `OTEL_EXPORTER_OTLP_ENDPOINT` | `OTEL_EXPORTER_OTLP_HEADERS` |
|---|---|---|
| Grafana Cloud | `https://otlp-gateway-<region>.grafana.net/otlp` | `Authorization=Basic <base64 of instanceId:token>` |
| Honeycomb | `https://api.honeycomb.io` | `x-honeycomb-team=<key>` |
| New Relic | `https://otlp.nr-data.net` | `api-key=<key>` |
| Datadog | A Datadog Agent or OpenTelemetry Collector with an OTLP receiver | As that agent or collector requires |

To keep several projects apart in one organisation, use resource attributes:

- `service.namespace`: the organisation or team
- `service.name`: the project or suite (default `devtools-tests`)
- `deployment.environment.name`: the environment

```sh
OTEL_SERVICE_NAME=shop-web-e2e \
OTEL_RESOURCE_ATTRIBUTES=service.namespace=acme,deployment.environment.name=staging,vcs.ref.head.name=main \
  npx --package=@wdio/opentelemetry wdio-otel push out/devtools-artifacts-*.json --artifact-base-url https://bucket.example/shop-web-e2e/run-1
```

These become filterable resource attributes on every span. Give each project its own bucket prefix for `--artifact-base-url`, so one project's zips never sit under another's.

## Stable attributes

These names, carriers and value shapes are the stable contract. A root span is named after the test's title, a group span after the group's title, and an action span after the command's title (its command name when it has none). The service name defaults to `devtools-tests`; `OTEL_SERVICE_NAME` overrides it. The span events are `console` and `http.request.failed` on the root span, and `exception` (with `exception.message`) on a failed action span.

| Key | Carrier | Type | When present |
|---|---|---|---|
| `service.name` | resource | string | Always |
| `cicd.pipeline.name`, `cicd.pipeline.run.id`, `cicd.pipeline.run.url.full`, `vcs.ref.head.name`, `vcs.ref.head.revision` | resource | string | Under GitHub Actions or GitLab CI, see CI metadata |
| `test.case.name`, `test.suite.name`, `session.id`, `devtools.test.uid`, `devtools.run.id` | root span | string | Always |
| `devtools.browser.name`, `devtools.browser.version`, `devtools.platform.name` | root span | string | When the manifest records them |
| `test.case.result.status` | root span | string: `pass`, `fail`, `skipped`, or the attempt's state as recorded | Absent only when the run recorded no outcome for the test |
| `devtools.test.attempt` | root span | number | Always |
| `devtools.test.final_attempt` | root span | boolean | Always |
| `devtools.time_source` | root span | `manifest`, `trace` or `manifest-file` | Always |
| `devtools.duration_ms` | root span | number, milliseconds | When a duration source exists; see Durations |
| `devtools.failed_action` | root span | string | Failed final attempt, with `--trace-zips` |
| `devtools.artifact.url` | root span | string | Final attempt, with `--artifact-base-url` and a retained zip |
| `devtools.action.key`, `devtools.action.method` | action span | string | With `--trace-zips` |
| `devtools.action.index` | action span | number | With `--trace-zips`; the ordinal within the test |
| `devtools.action.selector` | action span | string | With `--trace-zips`, when the command has a selector |
| `devtools.console.type`, `devtools.console.message` | `console` event | string | With `--trace-zips` and `--console-messages`, for warn and error lines |
| `url.path`, `http.request.method` | `http.request.failed` event | string | With `--trace-zips`, for status 0 or 400+ |
| `http.response.status_code` | `http.request.failed` event | number | As `url.path`, when the status is not 0 |
| `error.type` | `http.request.failed` event | string | As `url.path`, when the browser gave a failure reason, such as `net::ERR_ABORTED` |
| `exception.message` | `exception` event | string | On a failed action span, with `--trace-zips` |

**Durations.** `devtools.duration_ms` is the framework-reported test duration on the final attempt: the manifest's `durationMs`, else its `endTime` minus `startTime`, else the attempt record's `endTime` minus `startTime`, else (with `--trace-zips`) the first action or group start to the last action or group end. An earlier attempt uses its own record's `endTime` minus `startTime`. The root span's start and end come from the same times, but under `--trace-zips` the root also covers the zip's actions, so the span's duration can differ from the attribute. A manifest that gives `durationMs` without a start or end has the attribute but no timing of its own for the root, which is zero-width at the manifest file's mtime unless `--trace-zips` gives it one. `devtools.time_source` says where the duration came from: `manifest`, `trace` or `manifest-file`.

**Trace identity.** Each test is one trace, keyed by the run id and the test's uid, and each attempt is a root span in it. Without `TRACEPARENT` the trace id is derived from those two; a manifest without `attempts` gets random ids on each push. With `TRACEPARENT`, every attempt recorded under it is parented to the CI span and carries its trace id, so the whole CI job is one trace. Known limits: the same test in two browsers shares a trace, because its uid does not include the browser, and attempts are not linked to each other. The WebdriverIO service can also inject the attempt's traceparent into the app under test, so its backend spans parent to the attempt span. It is on only when the service sets `otel.propagateTo` to the app's origins, and only for WebdriverIO on Chrome and Edge (over CDP, which needs `puppeteer-core`; fetch and XHR only) or on Firefox with WebDriver BiDi (all requests, page loads included); see the service README. `browser.getTraceparent()` returns the same header for the running attempt, for an in-page SDK whose requests the service does not intercept.

## Telemetry

Every key, its carrier and when it is present is in [Stable attributes](#stable-attributes). The meanings the table cannot show:

- `test.suite.name` is the manifest's `specFile`, as the adapter recorded it. `session.id` is the manifest's `sessionId`. The `devtools.browser.*` keys come from `browserName`, `browserVersion` and `platformName`.
- A root's `test.case.result.status` is its attempt's state.
- `devtools.test.final_attempt` is `true` on the final attempt's root and `false` on each earlier one. Filter on it to count a test once.
- `devtools.failed_action` is the key of the first failing action in the final attempt's zip. It needs `--trace-zips`, and a passing test has none.
- `devtools.action.key` is the method plus its normalized selector, stable across runs so passing and failing runs line up. `devtools.action.index` is the ordinal within the test, and `devtools.action.method` is the command the action ran.
- `devtools.run.id` is the run identity.

Each attempt is one root span named after the test. A retried test therefore has one root per attempt, and each root's status is its own attempt's state. The trace id and span id of every root come from the manifest, as described under Stamped ids and TRACEPARENT.

A failed root's status description carries the attempt's error message: for a failed final attempt, the test's error when the manifest has one, else the final attempt record's error, else the first failing action's error (with `--trace-zips`). An earlier attempt carries the error its own record kept, if any. Mocha under `@wdio/selenium-devtools` hands a plugin no error for an attempt it is about to retry, so that attempt is pushed as failed with no message. A passing test never takes an error from a caught or retried command. A longer message is truncated to 4096 characters followed by `…`; the same applies to a failing action span's status and exception message.

Only the final attempt gets `devtools.artifact.url`. The URL is built from the zip's path relative to the manifest's directory, so a results folder can be unpacked anywhere and pushed, provided the zips are published under `--artifact-base-url` at the same relative paths. A per-object pre-signed URL cannot be the base, since its signature covers one object's path.

With `--trace-zips`, a failed action's span carries status `ERROR` and an exception event. A failure is decided by the same rule the rest of devtools uses: a poll that a passing wait retried past is not an error, and a wait that resolves `false` is one. A wait's polls are child spans of the wait's span.

With `--trace-zips`, the root span also carries these span events, each kind capped at the first 100 per test. Console events need `--console-messages`; their message text is capped at 1024 characters, and it can hold tokens, email addresses and other personal data, which reach the backend unredacted:

| Event | Attributes |
|---|---|
| `console` (`warn` and `error` lines, with `--console-messages`) | `devtools.console.type`, `devtools.console.message` |
| `http.request.failed` (status 0 or 400+, or a request the browser gave up on whatever status it was answered with) | `url.path` (the pathname only, no origin, query or fragment), `http.request.method`, `http.response.status_code` (omitted when the status is 0, no response), `error.type` (the browser's reason, such as `net::ERR_ABORTED`, when it gave one) |

What is exported is not redacted. By default and without any flag, a failed root's status description carries the test's error message, from the manifest's `error` or the final attempt record's. A failed action's message is added only with `--trace-zips`, as is each action span: its name is the action's title (its command name when it has none), and it carries `devtools.action.selector` and `devtools.action.key`, which hold the selector the command ran on. A title or selector can hold what the command was called with, such as a navigated URL. Failed requests' URL paths and the `devtools.failed_action` key are also `--trace-zips` output, and console text needs `--console-messages` on top of it. A query on `--artifact-base-url` is exported in every `devtools.artifact.url`.

Cucumber steps are not tests: the writer leaves a step out of `tests[]` when its scenario is listed there, so a step gets no span of its own, and a scenario zip that also lists its step uids counts as that one scenario's zip. The reader does not filter steps; manifests with a version from `MIN_ARTIFACTS_MANIFEST_VERSION` to `ARTIFACTS_MANIFEST_VERSION` are read, a newer one is skipped with a warning, and an older or invalid one is reported as a problem.

A test the run started but never finished has no recorded outcome. It is pushed without `test.case.result.status`, and the CLI warns `N test(s) in <file> have no recorded outcome and are pushed without a status`.

## Timestamps

A root span starts and ends at its attempt's `startTime` and `endTime` in the manifest. A test whose manifest entry carries no `attempts` uses the test's own timing instead: its `startTime`, `endTime` and `durationMs`. Under `--trace-zips`, a root is widened to cover the zip's actions, so every action falls inside its root. A root with no timing at all is zero-width at the manifest file's mtime. The SDK never stamps push time. A failed action's exception event is stamped at the action's end.

Because spans keep the test's own times, a push made after the run sends spans that are already minutes or hours old, and the backend has to accept them. Tempo 3 drops spans older than `live_store.wal.ingestion_time_range_slack` (2 minutes by default) from TraceQL metrics, so a dashboard counts nothing for a run pushed later than that, while the trace still opens by id. `examples/o11y` raises that setting to 24 hours. A search needs a time range that covers the test's own time, not the push time. Other backends were not tested. When the oldest span pushed ended more than an hour ago, the CLI prints a warning with its age.

A test's own `endTime` and `durationMs` are written when the adapter stamps them: the WDIO service does so as each test ends, and Selenium and Nightwatch take them from their suite stats once the suite has ended. A root's timing comes from its attempt record when the manifest has one. A test with no start and no end is timed at the manifest file's mtime (`devtools.time_source=manifest-file`). The Python adapter writes no manifest, so a pytest run has nothing to push.

## Attempts

Each attempt is pushed as its own root span. The final attempt's trace zip is the only zip read: it supplies the child spans, the failed action and the first-action timestamp. A passing retry therefore never carries the failing first attempt's error or zip. A zip with no key is matched to an attempt by its folder's `-retry<n>` suffix (no suffix is attempt 0), so a manifest with no artifact keys links the zip of the final attempt's folder. A session or spec zip is flat and covers every attempt of its tests, so a retried test links it as its final attempt's zip, with no action spans for the same reason as a shared zip. An earlier attempt's zip never stands in for a final attempt that has none; that test gets no zip and no action spans. The attempt record the writer stamped `final` is the final one; a manifest whose attempts do not have exactly one such record is rejected. WebdriverIO's `specFileRetries` reruns a failed spec in a fresh worker that writes its own manifest, numbered from the rerun's own attempt (1 for the first rerun). A manifest from a service version before that restarts at 0. Pushed together, a failed final that another manifest's final for the same test started after is pushed as an earlier attempt, so only the retry keeps `devtools.test.final_attempt=true`; that failed root still carries its own error, failed action and zip URL, since that worker's zip is the failure's replay. Finals that overlap in time, such as the same spec in two browsers, each keep theirs. Finals are compared only within the same browser name, browser version and platform, so a Chrome failure is not hidden by a later Firefox pass. The one residual: two runs with identical browser identity that run one after the other are still read as a retry. Two tests with the same full title in the same file share one test id, so the second is read as a retry and the first is stamped failed; this is a known limitation.

## Retain policies

A manifest recorded under `retain-on-failure` or `retain-on-first-failure` is pushed in full. Its dropped zips (`retained: false`) are neither linked nor read, so those tests have their root spans but no action spans and no artifact URL.

## Running in CI

Add a step after the test step. `npx --package=@wdio/opentelemetry` fetches the package when the project does not install it. Each adapter writes its manifests to a `test-results/` subfolder of the directory it resolves (the spec's or the config's folder), or of your `outputDir` when you set one, so adjust the glob to match. The CLI does not expand globs itself; the shell does, so leave the pattern unquoted. If nothing matches, the shell passes the pattern through and the CLI reports that it cannot read that file.

```yaml
- name: Push test results to OpenTelemetry
  if: always()
  env:
    OTEL_EXPORTER_OTLP_ENDPOINT: https://otlp.example.com
    # Optional: only when the collector needs a token
    OTEL_EXPORTER_OTLP_HEADERS: ${{ secrets.OTEL_EXPORTER_OTLP_HEADERS }}
    OTEL_SERVICE_NAME: shop-web-e2e
  run: npx --package=@wdio/opentelemetry wdio-otel push test-results/devtools-artifacts-*.json --run-id ${{ github.run_id }} --artifact-base-url https://bucket.example/run-${{ github.run_id }}
```

## Not included yet

Span links between attempts, a run root span, zip links for non-final attempts, `traceparent` injection from the Selenium and Nightwatch adapters, metrics and logs signals. The Python adapter writes no manifest, so a pytest run has nothing to push.
