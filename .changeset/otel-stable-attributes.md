---
'@wdio/opentelemetry': minor
---

Attribute names are the stable contract going forward: a rename breaks dashboards and queries that read them. `devtools.network.status` on the `http.request.failed` event is replaced by `http.response.status_code`, which is omitted when the request had no response status, and the browser's reason for the failure, such as `net::ERR_ABORTED`, moves from `error.message` to `error.type` on that event. `test.case.result.status` passes a state other than passed or failed through unchanged (for example `skipped`), and is omitted only when the run recorded no outcome. `error.message` is no longer set as an attribute; a failed root's status description carries the same message.

Migration: `error.message` is removed from spans; on `http.request.failed`, read `error.type` instead. Read the root span's status message instead, which carries the same text on a failed test. `devtools.network.status` on the `http.request.failed` event is renamed `http.response.status_code`, and the attribute is omitted when the status is unknown (no response, recorded as 0) rather than set to -1 or 0.
