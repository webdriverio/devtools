---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

List the response headers and the type of a `fetch` whose body the page never reads. Some Chrome versions report no end for such a request, and its row then carried the status alone.
