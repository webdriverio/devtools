---
'@wdio/nightwatch-devtools': patch
---

Show how long a native assertion waited. Under the BDD interface, where Nightwatch reports no per-assertion window, an assertion's row now ends when the assertion settled, or after the wait its failure message names, instead of lasting 1 ms at the moment it was queued.
