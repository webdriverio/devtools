---
'@wdio/devtools-backend': patch
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

Start on another port when two runs start at the same moment. Both found the same port free, and the second one failed with `EADDRINUSE`.
