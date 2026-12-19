---
'@wdio/devtools-service': minor
---

Multiremote support. Each instance records on its own: one trace per instance in trace mode, named `trace-<instanceName>-<sessionId>`, and one session per instance in the dashboard. Reruns work but always start new browsers: a multiremote run keeps no session for warm reruns.