---
'@wdio/devtools-service': minor
---

New `otel` option pushes the run's artifacts manifests to an OpenTelemetry collector when the run ends, through the optional peer `@wdio/opentelemetry`, with `artifactBaseUrl` and `traceZips`. It applies in trace and telemetry modes, is ignored with a warning in live mode, and forces the artifacts manifest. A missing package, a failed push or a push still running after `pushTimeoutMs` (30 s by default) logs a warning and never changes the run's exit code. The option needs `@wdio/opentelemetry` 1.0.0 or later (peer `>=1.0.0 <2`).
