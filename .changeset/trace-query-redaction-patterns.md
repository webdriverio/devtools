---
'@wdio/devtools-trace-query': minor
---

Add `redactPatterns` to `openTrace`, `openTraceSource` and `listTraces`: header names, URL query parameters, body fields (JSON keys at any depth and form fields) and literal texts that every query masks as `••••`, on top of the default redaction. The patterns never replace the defaults, `redact: false` turns both off, and invalid patterns are refused when the trace is opened or the folder listed. In a listing read from artifacts manifests, only titles are masked, so the uid, spec file and zip still open the test.
