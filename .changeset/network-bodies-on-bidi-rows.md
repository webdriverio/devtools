---
'@wdio/devtools-service': patch
'@wdio/selenium-devtools': patch
'@wdio/nightwatch-devtools': patch
'@wdio/devtools-backend': patch
---

With BiDi serving the session, a fetch or XHR the page makes is listed once and keeps its bodies. Its BiDi row now also carries the request and response bodies the page's own patch read. The WebdriverIO service and Nightwatch listed each fetch twice (a BiDi row without bodies beside the page's row), and Selenium kept only the BiDi row, so its fetch rows had no bodies in the Network tab or the trace. The page's XHR rows are now stamped when the request is sent rather than opened, which is when the browser starts it. A fetch called with a `Request` object is recorded with that request's method and headers, as fetch() sends it. A redirected fetch gives its request body to the row it was sent as and its response body to the row of the page it landed on, rather than listing the landed page's body on the 3xx row.
