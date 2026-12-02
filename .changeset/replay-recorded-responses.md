---
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
---

A rerun the dashboard starts with `replayFrom` serves the preserved run's recorded responses instead of reaching the server. Once the session's WebDriver BiDi channel is up, the adapter reads the responses from the backend and intercepts their URLs; from the first test's start, each request to a method and URL takes the recorded response with the same occurrence, and any request with none, or whose recorded response the browser refuses, goes to the server. A session without BiDi, or a backend that has nothing recorded, runs against the server as before. Every session in the run counts on the same recording, so a test that opens its own driver continues the suite's count.
