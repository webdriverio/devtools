---
'@wdio/devtools-service': minor
---

The WebdriverIO service can inject each test attempt's `traceparent` into the browser's requests, so the app under test's backend spans parent to the attempt span that `@wdio/opentelemetry` pushes. Set `otel.propagateTo` to the origins to cover (`https://api.example.com`, `http://127.0.0.1:5000`); requests to other origins are not held. It needs WebDriver BiDi and is off when the option is absent. A replayed rerun skips it, since its intercept already answers the requests.
