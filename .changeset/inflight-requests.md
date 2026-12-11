---
'@wdio/devtools-service': patch
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-backend': patch
'@wdio/devtools-app': patch
'@wdio/opentelemetry': patch
---

A request still waiting for its answer when the test ends is now listed, with no status, instead of being left out. A test that timed out on a slow API showed every request but that one, so its trace read as if the page never sent it.

- WebdriverIO lists each request when the browser sends it and completes the row when the answer arrives, as Selenium and Python already did.
- Nightwatch, reading Chrome's performance log, keeps a request that started in one read of the log until a later read shows it finish. A request that started and finished in different reads was dropped before; one still open at a read is now listed with no status. Each hop of a redirect now gets a row of its own, with its 3xx status, as it already did with BiDi.
- A trace now marks such a request as still in flight, so the player shows it that way rather than as a failed request with status 0, and `@wdio/opentelemetry` no longer counts it as failed. A request the browser gave up on still reads as failed, and traces written before this release read as they did.
