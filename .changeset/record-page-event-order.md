---
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
'@wdio/devtools-backend': minor
---

A new `recordOrder` option (default off) records the order in which each page saw its `fetch` and XHR answers, `setTimeout`, `setInterval` and `requestAnimationFrame` callbacks and input events, and keeps it with a preserved test, so a later rerun can replay that order. The WebdriverIO service also reads where each test command fell in that order (one extra page call per command) and stamps it on the command's row; Selenium and Nightwatch record the page's events only, for now. With the option off, nothing is recorded and no page call is added.
