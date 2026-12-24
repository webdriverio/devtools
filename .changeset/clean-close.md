---
'@wdio/devtools-backend': patch
'@wdio/devtools-service': patch
'@wdio/nightwatch-devtools': patch
'@wdio/selenium-devtools': patch
---

Closing the dashboard window, or pressing Ctrl+C in live mode or `show-trace`, ends without an error when the run itself had none. A run with failed tests still ends with the test runner's failing exit code.
