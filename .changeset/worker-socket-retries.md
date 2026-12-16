---
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-service': patch
---

A test run's connection to the DevTools backend is retried when an attempt fails before it ever opened: up to four more attempts, 250 ms apart. Before, one refused attempt lost the whole run's capture in live mode, and the Selenium adapter then waited its full 12 seconds for a dashboard signal that could never arrive. Messages the run publishes while a retry is pending are held and sent once it connects.

The error logged when connecting fails now names the cause, for example `connect ECONNREFUSED ::1:3000; connect ECONNREFUSED 127.0.0.1:3000`, where it used to end in an empty message.
