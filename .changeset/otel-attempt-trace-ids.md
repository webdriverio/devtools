---
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
---

The artifacts manifest now carries the run's `runId`, the parent trace context from `TRACEPARENT` when set, the browser name, version and platform, and an `attempts[]` list per test, with `final: true` on the attempt that decided the test. Each attempt entry holds a span id minted when the attempt starts, a trace id, and its own `error`. With a valid `TRACEPARENT`, every attempt carries the parent's trace id. Without one, every attempt of one test shares a trace id derived from the run id (`DEVTOOLS_RUN_ID`) and the test's uid, so a run id reused across runs puts the same test's attempts from those runs in one trace. Attempt numbers no longer repeat within a worker.
