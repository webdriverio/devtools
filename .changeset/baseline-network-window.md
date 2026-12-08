---
'@wdio/devtools-backend': patch
---

Preserve & Rerun and per-test trace zips keep the network requests made during each test. Requests whose start time is not epoch time were dropped from both: requests captured in the page (fetch and XHR with their response bodies, and Resource Timing loads), the WebdriverIO service's BiDi requests and Nightwatch's Chrome performance-log requests. A WebdriverIO run kept no network requests at all. Requests are now placed by their epoch time. A preserved attempt also keeps a request that started earlier and was still waiting for its response during the test.
