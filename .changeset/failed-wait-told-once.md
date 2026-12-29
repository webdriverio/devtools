---
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-app': patch
'@wdio/devtools-trace-query': patch
---

A wait that times out is listed once on the Errors tab, with what it waited for. A Nightwatch wait was listed again with the error of its last lookup, and a failed lookup inside a wait for the same element was listed beside it. Nightwatch's timeout message now has a likely cause too when the element was never there.
