---
'@wdio/devtools-app': minor
'@wdio/devtools-backend': minor
'@wdio/devtools-service': minor
'@wdio/nightwatch-devtools': minor
'@wdio/selenium-devtools': minor
---

Run all in parallel. With the dashboard's Parallel switch on, **Run all** runs up to `parallel` suites at once (3 unless the config says otherwise), like **Run failed**. WebdriverIO with Mocha or Jasmine, and Mocha with Selenium, also run suites of the same file beside each other; turn the switch off for suites that depend on each other. Nightwatch, Jest, Cucumber and Mocha's `--parallel` use their own workers, now as many as `parallel` says: set it if you launch with more than 3.
