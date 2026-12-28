---
'@wdio/devtools-app': minor
'@wdio/devtools-trace-query': minor
---

The Errors tab names the likely cause of a failed command from what the run recorded around it: a locator that matched nothing (with the elements the page did have) or several elements, an element covered, hidden, disabled or replaced, a failed or unanswered request, an error the page threw, a value read while the page was still loading, or a page that never loaded. Each cause links to its proof. A failed request or a page error counts as a cause only when the recording ties it to the failed step; one that merely happened during the test is listed as recorded nearby. Where nothing explains the failure it says what differed and names no cause. No model is involved and nothing is sent anywhere. A trace that failed opens on its first failed action with the cause in view, and "Copy for AI" carries it.

`wdio-trace-summary` prints the cause under each failed command, and `traceFailureCauses` and `traceActionWithCauses` return it to any tool.
