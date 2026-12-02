---
'@wdio/devtools-service': patch
---

A test run by a `specFileRetries` rerun records its real attempt number instead of 0, so `on-first-retry` now retains a rerun's trace and `retain-on-first-failure` does not.
