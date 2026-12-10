---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

Trace mode with `traceGranularity: 'test'` or `'spec'` now frees what each written trace captured instead of keeping it until the session ends. A long run used to grow memory with every action, by about 115 KB per action on a simple page, until the process ran out of memory; it now holds about two traces' worth. `traceGranularity: 'session'` still holds the whole session until it ends.
