---
'@wdio/nightwatch-devtools': patch
---

A Nightwatch run in live mode starts its first test as soon as the backend is up, about 10 seconds sooner. It no longer waits a fixed 10 seconds for the dashboard window: the window opens alongside the tests and the backend replays to it what the run sent before it connected, as the WebdriverIO service already does.
