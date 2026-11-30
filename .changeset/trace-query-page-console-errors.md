---
'@wdio/devtools-trace-query': minor
---

Count only the page's errors as console errors. `traceErrors` and the summary's `consoleErrors` no longer include the test runner's own error-level output, such as mocha's failure list or Nightwatch's assertion report, which repeats a failure already listed; the summary counts those lines apart as `testOutputErrors`, and `traceConsole` still returns them.
