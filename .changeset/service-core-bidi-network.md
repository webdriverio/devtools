---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
---

WebdriverIO network rows are now built by the same code as Selenium's and Nightwatch's, so the three adapters list requests alike.

- A request's duration comes from the browser's own fetch timings, so it no longer includes the time the event took to reach the test runner.
- A request the browser gave up on before any answer is typed by its URL, such as `script` for a `.js` file, instead of `other`.
- A response's type comes from the browser's reported MIME type rather than its `content-type` header; a response with neither is still typed by its URL.
- Row ids no longer start with the send time.
- At most 5000 requests are tracked at once, as with the other adapters; one still waiting keeps its place over finished ones.

For every adapter that reads WebDriver BiDi network events:

- A response served from the browser's cache shows its own short duration. Chrome reports a cache hit with the timings of the download that filled the cache, so every later load of a cached script showed the first download's duration.
- A response that received 0 bytes, such as a 204, shows a size of 0 B instead of none.
- A page load's HTML is no longer held a second time in the list of tracked requests, so it is freed with the test's other rows.
