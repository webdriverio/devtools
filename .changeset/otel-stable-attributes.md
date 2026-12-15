---
'@wdio/opentelemetry': minor
---

Attribute names are the stable contract going forward: a rename breaks dashboards and queries that read them. `test.case.result.status` is omitted, rather than set to undefined, when the run recorded no outcome.

Migration:

- On the `http.request.failed` event, `devtools.network.status` is renamed `http.response.status_code` and is omitted when the status is unknown (no response, recorded as 0) rather than set to -1 or 0.
- On the `http.request.failed` event, read the browser's reason for the failure, such as `net::ERR_ABORTED`, from `error.type` instead of `error.message`.
- On the root span, `error.message` is no longer set; on a failed root, read the span's status message instead, which carries the same text. A root that did not fail no longer carries its error text.
