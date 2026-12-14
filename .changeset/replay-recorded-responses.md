---
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
---

A rerun the dashboard starts with `replayFrom` serves the preserved run's recorded responses instead of reaching the server. Once the session's WebDriver BiDi channel is up, the adapter reads the responses from the backend and intercepts their URLs; from the first test's start, each request to a method and URL takes the recorded response with the same occurrence, and any request with none, or whose recorded response the browser refuses, goes to the server. A session without BiDi, or a backend that has nothing recorded, runs against the server as before. Every session in the run counts on the same recording, so a test that opens its own driver continues the suite's count. When the run ends, the WebdriverIO service removes the intercepts it added, so a browser session that outlives the run (watch mode, a kept rerun session) serves its next run from the server. In Chrome and Edge a recorded page load or form submit is not intercepted and reaches the server, since ChromeDriver cannot answer a page load held while a click or other WebDriver command waits for it; `fetch` and `XMLHttpRequest` calls are still served.
