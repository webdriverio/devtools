---
'@wdio/opentelemetry': patch
---

`wdio-otel` reports a request the browser gave up on as `http.request.failed`, whatever its status. The browser's reason, such as `net::ERR_ABORTED`, is on that event as `error.type`, the OpenTelemetry semantic-convention key.
