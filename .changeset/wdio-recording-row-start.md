---
'@wdio/devtools-service': patch
---

With `recordOrder`, a WebdriverIO command's row now starts once its place in the page order is read, as it already did in an ordered replay. An answer that reached the page while the mark was read no longer shows as arriving during the command, so Compare no longer flags a false "order" difference for it against a replay.
