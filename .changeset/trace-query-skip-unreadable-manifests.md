---
'@wdio/devtools-trace-query': patch
---

A run output folder holding an artifacts manifest that cannot be read, such as one an older run left without a manifest version, no longer fails as a whole. `listTraces` and `openTrace` skip that manifest and use the others, or read the folder as one without a manifest when none is left. `listTraces` lists the skipped file as `unreadable` with a `manifest` name and a `reason`, `openTrace`'s errors about the folder name it, and `wdio-trace-summary` lists it under **Not read**. When a uid and spec file still name one test in several sessions, `openTrace` asks for the session alone.
