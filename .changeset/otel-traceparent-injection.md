---
'@wdio/devtools-service': minor
---

The WebdriverIO service can inject each test attempt's `traceparent` into the browser's requests, so the app under test's backend spans parent to the attempt span that `@wdio/opentelemetry` pushes. Set `otel.propagateTo` to the origins to cover (`https://api.example.com`, `http://127.0.0.1:5000`); requests to other origins are not held. It is off when the option is absent. Chrome and Edge hold the requests over CDP, which needs `puppeteer-core` installed (an optional peer of the service); there only fetch and XHR carry the header, not page loads or navigations, and only the first tab is covered. Firefox needs WebDriver BiDi and, with it, holds page loads too; Firefox without BiDi and Safari warn and nothing is held. A replayed rerun skips it, since its intercept already answers the requests.

`browser.getTraceparent()` resolves to the running test attempt's `traceparent`, or `undefined` outside a test, for handing the attempt's context to an in-page SDK. It works without `propagateTo` or BiDi.
