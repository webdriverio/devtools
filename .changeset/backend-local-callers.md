---
'@wdio/devtools-backend': patch
---

The run, stop and baseline routes answer only a caller on this machine: a connection from this machine, a `Host` of `localhost`, `127.0.0.1`, `[::1]` or the configured `hostname`, and either no `Origin` or the dashboard's own. Any other web page, a page reached through DNS rebinding, or another machine gets a 403 before anything runs. With `hostname` bound to all interfaces, a dashboard opened from another machine can still watch a run but can no longer start, stop, preserve or compare one.
