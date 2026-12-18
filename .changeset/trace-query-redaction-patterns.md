---
'@wdio/devtools-trace-query': minor
---

Add `redactPatterns` to `openTrace` and `openTraceSource`: header names, URL query parameters, body fields (JSON keys at any depth and form fields) and literal texts that every query masks as `••••`, on top of the default redaction. The patterns never replace the defaults, `redact: false` turns both off, and invalid patterns are refused when the trace is opened.
