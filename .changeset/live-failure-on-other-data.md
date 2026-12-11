---
'@wdio/devtools-backend': patch
'@wdio/devtools-app': patch
---

Compare no longer reads "the test or app is broken" when a replay and a live rerun both fail but the live rerun failed on other data. A data flake can fail live too, on a different value: Compare now says the two failures received different values (for example, live received "erik" where the baseline received "1223"), without claiming a cause: when the server sends different data each run, more live reruns tell a data flake from a broken test or app. The backend keeps a failed rerun's error message with its outcome so Compare can tell the two apart.
