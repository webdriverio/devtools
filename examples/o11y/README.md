# Observability example: devtools traces in Grafana

This example pushes WebdriverIO devtools traces to an OTLP backend. The `otel` service option does this for you. For other frameworks or custom pipelines, run the CLI:

```bash
npx --package=@wdio/opentelemetry wdio-otel push <manifest...> [--artifact-base-url <url>] [--run-id <id>] [--trace-zips] [--console-messages] [--ignore-parent-sampling] [--dry-run]
```

## What gets pushed

For every attempt of every test:

- **One Tempo span per attempt.** Without `TRACEPARENT`, each attempt is a root span in its test's trace, and a retried test's attempts share that trace. With `TRACEPARENT`, attempts are children of the CI job's span. Trace and span ids are the ones recorded when the attempt started, so pushing the same manifest twice produces the same spans.
- **Span attributes** include the test name, status, duration, run id and artifact URL (what the dashboard queries), plus session id, test uid and browser name, version and platform where recorded (`session.id`, `devtools.test.uid`, `devtools.browser.name`, `devtools.browser.version`, `devtools.platform.name`). On GitHub Actions and GitLab CI, the pipeline and branch are resource attributes (`vcs.ref.head.name`, `vcs.ref.head.revision`, `cicd.pipeline.name`, `cicd.pipeline.run.id`). `test.suite.name` is the spec file relative to the directory the tests ran in.
- **Action spans with `--trace-zips`.** Each action of the final attempt becomes a child span (`devtools.action.key`, `devtools.action.index`). The CLI reads zips only with this flag.
- **A replay link to the zip in your own bucket.** Zips never go to the OTLP backend. You upload them, and `otel.artifactBaseUrl` (or `--artifact-base-url` for the CLI) sets where links point.

Known limitation: two tests with the same full title in one file share a test id. The second is read as a retry of the first, and the first is stamped failed.

## WDIO service configuration

```ts
process.env.DEVTOOLS_RUN_ID ??= `local-${Date.now()}`
services: [['devtools', {
    mode: 'trace',
    traceGranularity: 'test',
    tracePolicy: 'on',
    emitArtifactsManifest: true,
    otel: { artifactBaseUrl: `http://127.0.0.1:9000/traces/${process.env.DEVTOOLS_RUN_ID}`, traceZips: true },
}]]
```

`emitArtifactsManifest: true` writes `devtools-artifacts-<sessionId>.json` in trace mode. Without it, only an Allure reporter in the config enables it. The manifest and zips go to `test-results/` under `outputDir`, or under `rootDir` (the config file's directory) when `outputDir` is unset. The push reads from the same place.

`mode: 'telemetry'` writes the manifest without zips. That gives root spans but no failed-action data (see [Queries](#queries)). Set `traceZips` only when you have zips to read.

## Retain policies

`tracePolicy: 'retain-on-failure'` and `'retain-on-first-failure'` push in full, and every test gets its root span. Tests whose zips were dropped get no replay link and, under `--trace-zips`, no action spans.

## Steps

1. Start the stack from this directory:

   ```bash
   docker compose up -d
   ```

   `s3-init` creates the `traces` bucket with the read policy and CORS rule (see [One-click replay](#one-click-replay)), then exits.
2. Run your tests with the configuration above. If `DEVTOOLS_RUN_ID` is unset, the snippet sets it to `local-<timestamp>`; an existing value is reused, so the replay folder and `devtools.run.id` match. Set it yourself (for example to the CI run id) for a stable folder. Telemetry is pushed when the run ends. The push reads zips from disk, so it does not wait for the upload.
3. Upload the output directory to the bucket (see [Bring your own bucket](#bring-your-own-bucket)). Skip this for telemetry only; replay and `--trace-zips` need the zips.
4. Open Grafana at http://127.0.0.1:3001. The "WebdriverIO DevTools - Test Results" dashboard is provisioned from `grafana/`. Port 3001 because the devtools live backend takes port 3000 by default.

To use the dashboard in another Grafana, import `grafana/devtools-dashboard.json` (Dashboards > New > Import) and pick that Grafana's Tempo datasource in the Tempo variable.

**Local stack.** It listens on IPv4 loopback only, so use `127.0.0.1`, not `localhost`. A client that resolves `localhost` to `::1` without falling back is refused.

- OTLP: `127.0.0.1:4317` (gRPC), `127.0.0.1:4318` (HTTP).
- Tempo: `127.0.0.1:3200`.
- Bucket S3 API: `127.0.0.1:9000`, credentials `devtools` / `devtools-secret` (local use only).

The bucket is [RustFS](https://github.com/rustfs/rustfs), an S3-compatible store (MinIO no longer publishes Docker images). Any S3-compatible store works in its place.

Image tags: `grafana/otel-lgtm:0.37.0`, `rustfs/rustfs:1.0.1`, `amazon/aws-cli:2.37.13`. Grafana, Tempo and Prometheus state lives in the `lgtm-data` volume, so it survives `docker compose down` (not `down -v`).

## Runs pushed after they finish

Spans keep the test's own start and end times. The stack mounts `tempo/tempo-config.yaml` over the image's Tempo config. Re-copy that file from the image when the tag changes. It differs in three ways:

- **`live_store.wal.ingestion_time_range_slack` is `24h`** (Tempo default `2m`). With the default, spans that ended more than 2 minutes before the push are missing from TraceQL metrics and time-windowed search, so a late run shows 0 in every panel. Spans that ended between 5 seconds and about 97 minutes before the push were counted and found on Tempo 3.1 (`grafana/otel-lgtm:0.37.0`). Those checks ran up to 25 minutes after the push. 24h is the configured limit, not a tested one. Fresh spans can take a few minutes to appear. Verify that one printed line reads `24h0m0s` and the other lines keep `2m0s`:

  ```bash
  curl -s 127.0.0.1:3200/status/config | grep ingestion_time_range_slack
  ```
- **`overrides.defaults.ingestion.max_traces_per_user` is `0`** (no limit; default `10000`). Past the limit, Tempo drops traces but still answers the push with success, so `wdio-otel push` exits 0 and tests go missing. Two 20,000-test pushes in a row were both counted in full; more than 40,000 at once is not tested. Verify that no spans were dropped:

  ```bash
  curl -s 127.0.0.1:3200/metrics | grep tempo_discarded_spans_total
  ```
- **`query_frontend.metrics.max_duration` is `168h`** (default `24h`), so metrics panels work for ranges up to 7 days (a 7-day query returned 200 on `grafana/otel-lgtm:0.37.0`). Longer ranges fail with `metrics query time range exceeds the maximum allowed duration`.

Set the dashboard time range to when the tests ran, not when they were pushed; it defaults to the last 6 hours. A hosted Tempo, Grafana Cloud or another backend has its own limits, which this file does not change, and those are untested.

## One-click replay

The Test results table has one row per test (at most 200 in the time range). Its Replay column links to the zip, with two options in new tabs:

- **Open replay in …** goes to `${player_base}/?trace=<zip URL>`.
- **Download trace zip** goes to the zip itself, for dropping onto the player when the replay link fails.

`player_base` is the dashboard's Replay host variable (see the replay host note below). Your browser fetches the zip straight from the bucket, so the zip itself never passes through Grafana. A test whose zip was dropped has an empty Replay cell. An `s3://` URL is shown but its link does not open. `wdio-otel push` warns when `--artifact-base-url` is not `http(s)://`.

The hosted player downloads only `https:` zips or zips on its own origin, so replay needs an https bucket. The local bucket is `http://127.0.0.1:9000`, so Replay fails from `https://trace.webdriver.io` or a self-hosted player with `Could not open the trace URL: Only https URLs can be opened, and this one is http:`. Locally, use **Download trace zip** and drop the file on the player's landing screen (it accepts a dropped `.zip`). Use https in real deployments.

The bucket must allow anonymous `GET` and CORS from the replay host. `s3-init` applies `s3/bucket-policy.json` and `s3/cors.json` locally. The CORS rule names `https://trace.webdriver.io`, so a different `player_base` needs its origin added to `s3/cors.json`.

**Anyone who can reach the bucket host can download every trace in it, without credentials.** The local policy allows anonymous `s3:GetObject` on `traces/*`. A trace zip holds everything the run typed and displayed: typed input including passwords (in command rows and transcript), page text, DOM mutations, command arguments and test source. Span status descriptions are not scrubbed either; a failed test's status carries its error text unchanged. The example is safe only because every published port is bound to `127.0.0.1`. Do not copy this policy to a bucket reachable from a network you do not control. A query on the artifact base URL, such as a container-wide SAS token, is kept on every link, so it is exported in the `devtools.artifact.url` span attribute and reaches the telemetry backend, dashboard readers and the replay host; a per-object pre-signed URL cannot be the base. Otherwise a private bucket needs a gateway that authenticates the viewer.

**The replay host is opt-in.** `player_base` (the dashboard's Replay host variable, `https://trace.webdriver.io` by default) chooses where Replay opens a zip. For a self-hosted player, run this from the repo root; it serves one at `http://localhost:4173`:

```bash
pnpm player:hosted
```

Then set `player_base` to that origin. A chosen host gets CORS read access to the bucket and sees each zip URL (bucket host, path and any query on the base URL). Point `player_base` only at a viewer you trust with both. To change the default for everyone, edit the `player_base` variable in `grafana/devtools-dashboard.json`. This is POC-grade: for a private network, with no security review.

Chrome may ask for local network access when the replay host fetches from `127.0.0.1` or a private IP. Allow it, or replay will not load.

## Bring your own bucket

The access warning above applies to every bucket.

**RustFS (this stack):**

```bash
AWS_ACCESS_KEY_ID=devtools AWS_SECRET_ACCESS_KEY=devtools-secret \
  aws --endpoint-url http://127.0.0.1:9000 s3 cp --recursive ./test-results/ s3://traces/<run-id>/
```

**Amazon S3:**

```bash
aws s3 cp --recursive ./test-results/ s3://<bucket>/<run-id>/
```

**Google Cloud Storage:**

```bash
gcloud storage cp --recursive ./test-results/ gs://<bucket>/<run-id>/
```

**From `wdio.conf.ts`** (AWS SDK v3). Install the SDK:

```bash
npm i -D @aws-sdk/client-s3
```

Add `onComplete: uploadRunArtifacts` to `config`. Keys are `<run-id>/<folder>/trace.zip` and `<run-id>/devtools-artifacts-<id>.json`, the paths `otel.artifactBaseUrl` resolves to: replay needs each zip at its path relative to the manifest, under the base URL. The code targets local RustFS; for AWS, drop `endpoint` and `forcePathStyle` and set `AWS_REGION`.

```ts
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

const BUCKET = 'traces'
const MANIFEST_FILE = /^devtools-artifacts-.+\.json$/
const s3 = new S3Client({ region: 'us-east-1', endpoint: 'http://127.0.0.1:9000', forcePathStyle: true })

export async function uploadRunArtifacts(_exitCode: number, config: WebdriverIO.Config) {
  const runId = process.env.DEVTOOLS_RUN_ID
  if (!runId) throw new Error('DEVTOOLS_RUN_ID is unset: the upload needs it for the bucket folder')
  const dir = path.join(config.outputDir || config.rootDir, 'test-results')
  const runStartMs = Date.now() - process.uptime() * 1000
  const names = await readdir(dir, { recursive: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return []
    throw err
  })
  const files = names
    .map((name) => name.split(path.sep).join('/'))
    .filter((rel) => rel.endsWith('.zip') || (!rel.includes('/') && MANIFEST_FILE.test(rel)))
  for (const rel of files) {
    const file = path.join(dir, rel)
    if ((await stat(file)).mtimeMs < runStartMs) continue
    const Body = await readFile(file)
    await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: `${runId}/${rel}`, Body }))
  }
}
```

Run it with these variables set:

```bash
export AWS_ACCESS_KEY_ID=devtools AWS_SECRET_ACCESS_KEY=devtools-secret AWS_REGION=us-east-1
```

Without `credentials`, the SDK reads those variables, so any AWS credentials work. Upload and push can run in either order.

## GitHub Actions

```yaml
jobs:
  e2e:
    runs-on: ubuntu-latest
    env:
      OTEL_EXPORTER_OTLP_ENDPOINT: ${{ secrets.OTEL_EXPORTER_OTLP_ENDPOINT }}
      OTEL_EXPORTER_OTLP_HEADERS: ${{ secrets.OTEL_EXPORTER_OTLP_HEADERS }}
      DEVTOOLS_RUN_ID: ${{ github.run_id }}
      DEVTOOLS_ARTIFACT_BASE_URL: https://traces.example.com/${{ github.run_id }}
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - name: Run tests
        run: npx wdio run wdio.conf.ts
      - name: Upload traces
        if: always()
        run: aws s3 cp --recursive test-results/ s3://bucket/${{ github.run_id }}/
```

On GitHub Actions, the push reads branch, commit and run from runner variables. Do not set `OTEL_RESOURCE_ATTRIBUTES` in the job; a key set there replaces the detected one. `DEVTOOLS_RUN_ID` is both the upload folder and `devtools.run.id`, so a job re-run reuses it.

In CI, set `otel.artifactBaseUrl` from the job's variable: `artifactBaseUrl: process.env.DEVTOOLS_ARTIFACT_BASE_URL`. The address must meet the requirements in [One-click replay](#one-click-replay). Configure the upload step's AWS credentials as your organisation requires (for example `aws-actions/configure-aws-credentials`).

## Grafana Cloud

Point the standard OTLP variables at your stack:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp-gateway-<region>.grafana.net/otlp
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Basic <base64 of instanceId:token>"
```

## Multiple projects

To separate projects or teams in one backend, set `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES`, as described in `packages/otel/README.md` ("Sending to a hosted platform and separating projects").

The provisioned dashboard filters on `resource.service.name="devtools-tests"`. Projects under another service name show nothing until you edit the queries in `grafana/devtools-dashboard.json`. Project and namespace variables are planned.

## Queries

Each attempt is a Tempo span named after the test, with `service.name` `devtools-tests`.

- Test-level panels count final attempts only (`span.devtools.test.final_attempt = true`), so a retried test counts once and a test that failed then passed is not a failure.
- The Flaky panel reads earlier attempts through `span.devtools.test.attempt`. Spans pushed before that attribute existed carry none.
- The Failing test traces table lists traces. Under `TRACEPARENT`, each row is a whole CI job, not one test. Test results and metrics panels select attempt spans by attribute, so they are unaffected.
- Metrics panels read at most 7 days (`query_frontend.metrics.max_duration` in `tempo/tempo-config.yaml`).

**Passed tests in the range, from final attempts:**

```traceql
{ resource.service.name="devtools-tests" && span.test.case.result.status = "pass" && span.devtools.test.final_attempt = true } | count_over_time()
```

**p95 duration per test** (Tempo estimates it from power-of-two histogram buckets, so values are approximate):

```traceql
{ resource.service.name="devtools-tests" && span.test.case.result.status != nil && span.devtools.test.final_attempt = true } | quantile_over_time(span.devtools.duration_ms, .95) by (span.test.case.name)
```

**Top 10 failing actions.** `devtools.failed_action` comes from the test's trace zip. This query and the Top failing actions panel fill only for runs in trace mode with `traceGranularity: 'test'` pushed with `--trace-zips`. Telemetry-only runs leave them empty.

```traceql
{ resource.service.name="devtools-tests" && span.test.case.result.status = "fail" && span.devtools.test.final_attempt = true && span.devtools.failed_action != nil } | count_over_time() by (span.devtools.failed_action) | topk(10)
```

**Passed after a retry.** A `specFileRetries` rerun carries its real attempt number, so it counts with in-process retries.

```traceql
{ resource.service.name="devtools-tests" && span.test.case.result.status = "pass" && span.devtools.test.attempt > 0 } | count_over_time()
```

**Failed attempts in search** (includes earlier attempts that a later one passed):

```traceql
{ resource.service.name="devtools-tests" && span.test.case.result.status = "fail" }
```

**Failed final attempts on one branch** (`vcs.ref.head.name` is set on GitHub Actions and GitLab CI):

```traceql
{ resource.service.name="devtools-tests" && resource.vcs.ref.head.name = "<branch>" && span.test.case.result.status = "fail" && span.devtools.test.final_attempt = true }
```

**Final attempts on one browser, by status:**

```traceql
{ resource.service.name="devtools-tests" && span.devtools.browser.name = "<browser name>" && span.devtools.test.final_attempt = true } | count_over_time() by (span.test.case.result.status)
```

**Every run of one test**, to compare a passing trace with a failing one:

```traceql
{ span.test.case.name = "<title>" }
```
