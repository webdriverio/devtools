---
'@wdio/devtools-backend': patch
---

Preserving a test after it was rerun keeps only its latest attempt. The backend dropped a test's earlier attempt by the uid its commands were tagged with, but an adapter does not always tag them with the test row's uid (the WebdriverIO service computes its own, and Nightwatch's per-file hooks reuse the first test's), so every earlier attempt stayed and Compare showed the commands of each run in a row. An earlier attempt's commands are now also dropped when they ran inside that attempt and their call site is in the test's own lines, which leaves a parallel test's commands in place.
