---
'@wdio/devtools-service': minor
'@wdio/selenium-devtools': minor
'@wdio/nightwatch-devtools': minor
'@wdio/devtools-backend': minor
'@wdio/devtools-app': minor
---

With `recordOrder` on, a trace zip now carries the recorded page order as `trace.order` (one event per line), and each action placed in that order carries `pageSeq` on its `before` event, so a trace can later be replayed in the order it was recorded. Per-test and per-spec traces carry the events of their own window. The trace reader reads both back. Without `recordOrder`, trace zips are unchanged.
