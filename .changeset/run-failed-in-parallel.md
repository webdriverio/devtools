---
'@wdio/devtools-app': minor
'@wdio/devtools-backend': minor
'@wdio/devtools-service': minor
'@wdio/nightwatch-devtools': minor
'@wdio/selenium-devtools': minor
---

Rerun the failed tests in parallel. "Run N failed" under the list of tests starts every suite with a failed test at once, up to 3, and suites from the same file count too. The Parallel switch below the button runs them one after the other instead, and the new `parallel` option sets the number. A rerun on save goes by the same switch: it reruns all the suites of a saved file, or after "Run N failed" the tests that still fail.
