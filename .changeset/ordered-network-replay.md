---
'@wdio/devtools-service': minor
'@wdio/devtools-backend': minor
'@wdio/devtools-script': minor
'@wdio/devtools-app': minor
---

Replay network now replays in the recorded order when the preserved run recorded it (`recordOrder: true`, WebdriverIO). Each `fetch` / XHR answer, timer and animation frame is held, then released one at a time in the order the failed run's page saw it, before the test command that came after it; the page's clock moves only to each released event's recorded time and `Math.random` is seeded, so a failure caused by the order its page saw things in fails on every replay. What the replay cannot follow is skipped and logged. The backend serves the order with the recorded responses, and Compare names the order in its reading after such a replay. Selenium, Nightwatch and Python still replay the responses without their order.
