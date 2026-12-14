---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-backend': patch
'@wdio/devtools-app': patch
---

The trace player shows the response body of a fetch or XHR call captured in the page. The trace zip stored the body, but it wrote the row's mime type as empty, so the player treated the body as binary and left it out. The zip now takes the mime type from the response's `content-type` header, and the player reads it from there for zips written before this fix.
