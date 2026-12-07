---
'@wdio/devtools-service': minor
'@wdio/devtools-backend': minor
---

The dashboard's reruns of a WebdriverIO test reuse a browser session instead of starting everything again (`warmReruns`, on by default in live mode). The first rerun of a spec file starts a browser and keeps it open; every later rerun of that file runs in a worker that attaches to it, so it starts no launcher, driver or browser, and its pages load from the browser's cache. Before each such rerun the service resets the browser: extra windows closed, cookies deleted, the last origin's storage cleared and the page left on `about:blank`. Reruns the kept session cannot serve start as before: Run all, Cucumber, several capabilities, a runner other than the local one, a spec whose rerun is still running, or `warmReruns: false`. Stop ends the kept session and its driver, and closing the dashboard ends them all. The backend takes the handler through `setWarmRerunHandler`.
