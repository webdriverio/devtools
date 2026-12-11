---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-backend': patch
'@wdio/devtools-app': patch
'@wdio/opentelemetry': patch
---

A trace zip keeps why the browser gave up on a request. A request answered and then cancelled, such as a 404 script Chrome stops loading or a response cancelled mid-download, keeps the status it was answered with, so its error is what marks it failed. The zip now stores that error beside the status, and the trace player shows it. `wdio-otel` reports such a request as `http.request.failed`, whatever its status, with the error as an `exception` event's `exception.message`.
