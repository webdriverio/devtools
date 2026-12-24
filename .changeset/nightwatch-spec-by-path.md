---
'@wdio/nightwatch-devtools': patch
---

A test keeps its commands and its place in the tree when its spec is run by its path from outside `src_folders`, when `src_folders` names the spec file itself, and when `src_folders` has several entries of which one is nested, such as `test/e2e`. Before, the dashboard showed no test for it.
