---
'@wdio/opentelemetry': patch
---

- `wdio-otel push` now gives up on an unreachable collector within about twice the OTLP export timeout (default 10 s, from `OTEL_EXPORTER_OTLP_TRACES_TIMEOUT` or `OTEL_EXPORTER_OTLP_TIMEOUT`) instead of stalling for minutes in the TCP connect. Exception: when any `OTEL_EXPORTER_OTLP_*CERTIFICATE`, `OTEL_EXPORTER_OTLP_*CLIENT_CERTIFICATE` or `OTEL_EXPORTER_OTLP_*CLIENT_KEY` variable is set to a non-blank value, the exporter builds its own agent from those files and the connect is still not bounded.
