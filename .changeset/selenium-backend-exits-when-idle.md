---
'@wdio/selenium-devtools': patch
'@wdio/devtools-backend': patch
---

The Selenium adapter's DevTools backend now exits once its run is over and the dashboard is closed. It runs as a separate process so it outlives the test runner, and nothing stopped it before, so every live run left one behind holding a port, and each new run started on the next port up. A run with `openUi: false`, where no dashboard ever connects, still leaves its backend serving, so its URL can be opened after the run.

`start()` in `@wdio/devtools-backend` takes an optional `idleExit: { afterMs, onIdle }`: once a dashboard has connected, and then no dashboard and no test process stay connected for `afterMs`, it calls `onIdle`. The Selenium adapter waits 5 seconds, so reloading the dashboard does not end it.
