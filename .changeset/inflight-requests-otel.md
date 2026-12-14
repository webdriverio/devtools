---
'@wdio/opentelemetry': patch
---

`wdio-otel` no longer counts a request still in flight when the trace was written as failed. No `http.request.failed` event is emitted for it.
