---
'@wdio/devtools-app': patch
'@wdio/devtools-trace-query': patch
---

An error a test or a hook throws itself, such as the one Selenium's `Select` throws for an option that does not exist, has a likely cause like a failed command's. The trace player lists it: it said "No errors" for such a trace. `wdio-trace-summary` prints the cause, and `traceFailureCauses` takes the failed step's id.
