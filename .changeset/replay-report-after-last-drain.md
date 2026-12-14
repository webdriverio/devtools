---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

A replayed test's report now includes the requests its page refused after the test's last command. At a replayed test's end the page is drained once more before the report is taken, so such a request is listed under that test instead of the next one, or under none for a suite's last test.
