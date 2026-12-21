---
'@wdio/devtools-service': patch
---

The build empties `dist` before it starts, so a chunk left by an earlier build no longer ships in the published package.
