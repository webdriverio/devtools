---
'@wdio/devtools-service': patch
'@wdio/nightwatch-devtools': patch
'@wdio/selenium-devtools': patch
---

Keep the time spent retrying on a command's row. A command that polled several times, folded into one row, now starts at its first poll instead of its last, and a WebdriverIO `expect` matcher's row starts when the matcher began, so its retrying (up to the default 10 s wait) shows on the row instead of as an empty gap before it.
