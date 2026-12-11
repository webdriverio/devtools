---
'@wdio/devtools-backend': patch
'@wdio/devtools-app': patch
---

Compare no longer reads "the test or app is broken" when a replay and a live rerun both fail but the live rerun failed on other data. A data flake can fail live too, on a different value: Compare now says what each run received (for example, live received "erik" where the baseline received "1223") and that the failure follows the data. The backend keeps a failed rerun's error message with its outcome so Compare can tell the two apart.
