---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-backend': patch
---

A trace says that a test or step failed when none of its own actions did, such as a test that threw or a plain assertion, with the error. A test that failed before its first action is listed too. The trace player showed the one as passed and left the other out.
