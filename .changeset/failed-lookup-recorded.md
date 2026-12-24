---
'@wdio/devtools-service': patch
'@wdio/nightwatch-devtools': patch
'@wdio/selenium-devtools': patch
'@wdio/devtools-backend': patch
---

A trace keeps the element lookup a test failed on (`findElement`, or a `$` that matched several elements), which it left out before, so the failure had no row of its own.
