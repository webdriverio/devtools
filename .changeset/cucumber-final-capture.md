---
'@wdio/devtools-service': patch
---

Capture the page a cucumber scenario ended on at its last step, or at the step that failed, before the user's `After` hooks run. A hook that ended or reloaded the session left the scenario's last action and assertions showing a blank `about:blank` page, so a failing scenario had no picture of its failure. A test whose session a hook replaced also takes no end-of-test capture from the new session.
