---
'@wdio/devtools-script': patch
'@wdio/devtools-backend': patch
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

One read of the page collector now returns at most 6 MB of trace data, and the adapter reads again until nothing is left. On a heavy page, a test that ran for a few minutes could build a reply of over 20 MB, which Appium's Safari Web Inspector connection cannot carry: an older XCUITest driver exited, and a newer one lost that part of the trace. A single item over 16 MB is kept in a smaller form: a network row without its large bodies, a console entry without its arguments, or a cut error message. A DOM change is always kept whole.
