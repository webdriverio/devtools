---
'@wdio/devtools-app': patch
'@wdio/devtools-backend': patch
'@wdio/devtools-service': patch
'@wdio/nightwatch-devtools': patch
'@wdio/selenium-devtools': patch
---

A test can be rerun while other tests are still running. The others keep the actions they already had, the rerun test keeps one attempt's actions and stays on its spinner until the rerun ends, and Preserve & Rerun works on it afterwards. The worker that ran it first went on reporting its old result, which mixed the two attempts and could empty the rerun's data.
