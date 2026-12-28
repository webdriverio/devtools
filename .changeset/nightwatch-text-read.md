---
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-app': patch
'@wdio/devtools-trace-query': patch
---

A failed Nightwatch assertion about a part of a text, such as `assert.textContains` or `assert.urlContains`, shows the text it read as the actual value, and its likely cause quotes the page. It showed only that the part was missing.
