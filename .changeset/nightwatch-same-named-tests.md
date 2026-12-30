---
'@wdio/nightwatch-devtools': patch
---

Two files that each have a test of the same name keep their own rows in the dashboard and the trace. The second file's test used to take the place of the first one's.
