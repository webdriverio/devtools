---
'@wdio/devtools-service': patch
---

Capture the page a cucumber scenario ended on at its last step, or at the step that failed, before the user's `After` hooks run. A hook that ended or reloaded the session left the scenario's last action and assertions showing a blank `about:blank` page, so a failing scenario had no picture of its failure. A session that a hook replaced after a test's last action is never captured as that test's last page, at test end or at worker end.
