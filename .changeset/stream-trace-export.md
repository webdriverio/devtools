---
'@wdio/devtools-service': patch
'@wdio/nightwatch-devtools': patch
'@wdio/selenium-devtools': patch
'@wdio/devtools-backend': patch
---

A trace zip is written to disk as it is built instead of being held in memory first, which takes the zip's own size, several times over, off the memory a long `traceGranularity: 'session'` run needs when it ends. It is written about twice as fast too, and the adapters need one dependency less (`yazl`).
