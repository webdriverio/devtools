---
'@wdio/devtools-backend': minor
---

The backend serves a preserved test's recorded responses at `GET /api/baseline/:testUid/responses`, for a rerun that replays them. Each response is an `http(s)` request the driver listed from the test's start with a status and a body, keyed by method, URL and its occurrence in start order; encoding, length, hop-by-hop, proxy, connection-scoped and redacted headers are left out. A run request may name the preserved test in `replayFrom`: the backend then keeps every baseline, passes the uid to the rerun process in `DEVTOOLS_REPLAY_FROM`, and refuses the request with a 409, without announcing a run, when no run was preserved for it.
