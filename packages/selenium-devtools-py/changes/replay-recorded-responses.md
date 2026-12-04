---
minor
---

A rerun the dashboard starts with `replayFrom` serves the preserved run's recorded responses instead of reaching the server. Once the driver's WebDriver BiDi network capture is attached, the adapter reads the responses from the backend and intercepts their URLs; from the test's start, each request to a method and URL takes the recorded response with the same occurrence, and any request with none goes to the server. A driver a test's fixture builds counts from when it is armed. Every driver in the run counts on the same recording, so a test that builds its own driver continues the suite's count. In Chrome and Edge a recorded page load or form submit is not intercepted and reaches the server, since ChromeDriver cannot answer a page load held while a click or other WebDriver command waits for it; `fetch` and `XMLHttpRequest` calls are still served.
