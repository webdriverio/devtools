---
'@wdio/devtools-service': patch
---

List network responses that carry no `content-type`, such as a redirect, a 204 or a CORS preflight, which were dropped before. A form submit answered by a redirect now shows its `POST` with the 3xx status beside the page the browser loaded next, each hop a row of its own.
