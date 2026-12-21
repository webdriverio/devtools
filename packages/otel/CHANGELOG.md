# @wdio/opentelemetry

## 0.2.0

### Minor Changes

- 7443cd3: Attribute names are the stable contract going forward: a rename breaks dashboards and queries that read them.

  Migration:

  - On the `http.request.failed` event, `devtools.network.status` is renamed `http.response.status_code` and is omitted when the status is unknown (no response, recorded as 0) rather than set to -1 or 0.
  - On the `http.request.failed` event, read the browser's reason for the failure, such as `net::ERR_ABORTED`, from `error.type` instead of `error.message`.
  - On the root span, `error.message` is no longer set; on a failed root, read the span's status message instead, which carries the same text. A root that did not fail no longer carries its error text.

## 0.1.0

### Minor Changes

- 0260fa4: New `wdio-otel` CLI pushes the tests listed in devtools artifacts manifests to an OpenTelemetry collector as spans (the WebdriverIO, Selenium and Nightwatch adapters write a manifest in `mode: 'telemetry'`, or in trace mode with `emitArtifactsManifest: true`; WebdriverIO also writes one unasked when an Allure reporter is configured, and Selenium when an allure-js-commons runtime is active, unless `emitArtifactsManifest: false` is set). Each test attempt is a root span carrying its status, duration and failure, with the trace and span ids the run recorded, so re-pushing a manifest that carries attempt records produces the same spans; with `--trace-zips`, the actions of a retained trace zip become child spans. Export runs in bounded sequential batches, and a failed batch stops the push with an exact report of spans that reached the collector, spans that did not, and the tests not sent. Root spans carry session, test uid and browser attributes, CI pipeline and ref attributes are detected on GitHub Actions and GitLab CI, and `test.suite.name` is the spec file as the adapter recorded it. `--run-id`, `--console-messages` (console text, off by default, may hold personal data) and `--ignore-parent-sampling` (manifests under an unsampled `TRACEPARENT` are skipped unless set) are new flags. See the package README.

### Patch Changes

- 5d04b62: A request still waiting for its answer when the test ends is now listed, with no status, instead of being left out. A test that timed out on a slow API showed every request but that one, so its trace read as if the page never sent it.

  - WebdriverIO lists each request when the browser sends it and completes the row when the answer arrives, as Selenium and Python already did.
  - Nightwatch, reading Chrome's performance log, keeps a request that started in one read of the log until a later read shows it finish. A request that started and finished in different reads was dropped before; one still open at a read is now listed with no status. Each hop of a redirect now gets a row of its own, with its 3xx status, as it already did with BiDi.
  - A trace now marks such a request as still in flight, so the player shows it that way rather than as a failed request with status 0, and `@wdio/opentelemetry` no longer counts it as failed. A request the browser gave up on still reads as failed, and traces written before this release read as they did.

- 7022ae0: A trace zip another test tool wrote now reads with what a debugging agent needs, in both the layout it used before and the one it uses now:

  - A failed assertion shows the message the test runner reported, with its expected and actual values, instead of a bare "Expect failed".
  - An error the page threw and did not catch is listed with the console errors.
  - Each action shows the source around its call, and its title names what it acted on, such as `Uncheck getByRole('checkbox').nth(1)`.
  - The filmstrip shows again in the newer layout, which stores frames by path, so `traceScreenshot` returns the page at an action.
  - A request that failed in transport reads as status 0 with no duration, where that writer stores -1.
  - A runner step the summary names opens as the one action it stands for.

  Error messages no longer carry terminal colour codes, in any trace. Images and attachments in a folder are read only when shown, as `resources/` entries already were.

- ced0b70: A trace zip keeps why the browser gave up on a request. A request answered and then cancelled, such as a 404 script Chrome stops loading or a response cancelled mid-download, keeps the status it was answered with, so its error is what marks it failed. The zip now stores that error beside the status, and the trace player shows it. `wdio-otel` reports such a request as `http.request.failed`, whatever its status, with the error in `error.message`.
