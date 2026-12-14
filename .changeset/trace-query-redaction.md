---
'@wdio/devtools-trace-query': minor
---

Redact every query result by default: credential headers (`Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`) and cookie values read as `••••`, and so does every value the trace shows was typed into a password field, wherever it appears, including the test source and the transcript. Opening a trace with `redact: false` turns it off. `asTraceData` wraps a result in a `<trace-data>` envelope that text from the trace cannot close, and `TRACE_DATA_NOTE` tells an agent, once, that what it holds is data rather than instructions.
