---
'@wdio/devtools-backend': minor
'@wdio/devtools-shared': minor
'@wdio/devtools-app': minor
---

Preserve and Compare keep a multiremote run's instances apart. The backend records each session's commands, network, console and metadata on their own, a preserve captures the instance the dashboard shows (`BaselinePreserveRequest.sessionId`, echoed on `PreservedAttempt.sessionId`), and Compare pairs the baseline with the same instance's latest run. Runs whose frames carry no session id behave as before.
