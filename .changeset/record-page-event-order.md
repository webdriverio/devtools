---
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
'@wdio/devtools-backend': minor
---

A new `recordOrder` option (default off) records the order in which each page saw its `fetch` and XHR answers, `setTimeout`, `setInterval` and `requestAnimationFrame` callbacks and input events, and keeps it with a preserved test, so a later rerun can replay that order. Each test command's row also says where it fell in that order (one extra page call per command). With the option off, nothing is recorded and no page call is added.
