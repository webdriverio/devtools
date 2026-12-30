---
'@wdio/devtools-service': patch
---

A click that opens another page no longer prints `Failed to capture trace: … Cannot find context with specified id` as an error. The page was replaced while DevTools read it, and the next read gets the new page.
