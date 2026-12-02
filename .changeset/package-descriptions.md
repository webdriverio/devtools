---
"@wdio/devtools-service": patch
"@wdio/selenium-devtools": patch
"@wdio/nightwatch-devtools": patch
"@wdio/devtools-backend": patch
"@wdio/devtools-app": patch
"@wdio/devtools-script": patch
---

The npm description and keywords of each adapter and the backend now say what it is for: debugging tests in that framework, with a live dashboard and replayable trace files. The repository link of the service, backend, app and script packages now points at the folder each one lives in, so npm's link to the source no longer leads to a missing page.
