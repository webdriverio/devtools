---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

Trace mode with `traceGranularity: 'session'`, the default, now moves each screenshot, filmstrip frame, page text, page source, request and response body and long command result to a temporary folder within about a second of its capture, instead of holding it in memory until the session ends, and reads them back one at a time as the trace is written. The written trace is unchanged. The files are encrypted with a key that only the running process holds. The folder is removed when the run ends, and one left behind by a process that crashed is removed by a later run. Without a usable temporary folder the captures stay in memory, as before.
